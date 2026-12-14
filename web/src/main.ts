import './style.css';
import { GalaxyRenderer, PLANET_STRIDE, type HitTarget } from './renderer';
import {
  clampGalaxySizeForScenario,
  getScenarioById,
  type ScenarioId,
} from './scenarios';
import {
  loadPersistedSettings,
  savePersistedSettings,
  type PersistedSettings,
} from './settingsStorage';
import { UiController } from './ui';
import { ReplayPanel } from './replayPanel';
import { LiveRecorder, recordingSupported, type RecordSource } from './recorder';
import { initScreenshotStudio } from './screenshotStudio';
import {
  bindMcpSeat,
  createArenaMatch,
  deleteArenaMatch,
  abortArenaMatch,
  fetchArenaMatches,
  fetchMcpSeats,
  fetchReplays,
  forceStartArenaMatch,
  LocalWasmTransport,
  normalizeServerUrl,
  RemoteArenaTransport,
  replayDownloadUrl,
  startReplayPlayback,
  type SimTransport,
  type TransportFrame,
} from './transport';
import type {
  ArenaMatchSummary,
  DiffractionMode,
  EquilibriumMode,
  FleetView,
  GalaxyShape,
  GalaxySize,
  HudSnapshot,
  MapSelection,
  RangeContourMode,
  RenderFrame,
  ScannerFieldSettings,
  TransportMode,
} from './types';
import type { InitialSimSettings } from './workerProtocol';

const MAX_HISTORY_SNAPSHOTS = 600;
const HISTORY_SAMPLE_EVERY_TICKS = 2;

function randomSeed(): number {
  return Math.floor(Math.random() * 900000 + 100000);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy execCommand fallback
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function downloadJsonFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

interface LiveBufferBacking {
  planets: ArrayBuffer;
  fleets: ArrayBuffer;
  debris: ArrayBuffer;
}

async function bootstrap(): Promise<void> {
  const persisted: PersistedSettings = loadPersistedSettings();
  const persistSettings = (): void => {
    savePersistedSettings(persisted);
  };

  // Enforce active scenario locks on initial persisted settings
  const initialScenario = getScenarioById(persisted.scenarioId);
  persisted.galaxySize = clampGalaxySizeForScenario(persisted.galaxySize, initialScenario);
  if (initialScenario.locks.galaxyShape) persisted.galaxyShape = initialScenario.locks.galaxyShape;
  if (initialScenario.locks.wormholePairs !== undefined) {
    persisted.wormholePairs = initialScenario.locks.wormholePairs;
  } else if (
    initialScenario.locks.minWormholePairs !== undefined &&
    persisted.wormholePairs < initialScenario.locks.minWormholePairs
  ) {
    persisted.wormholePairs = initialScenario.locks.minWormholePairs;
  }
  if (initialScenario.locks.interceptRad !== undefined) {
    persisted.interceptRad = initialScenario.locks.interceptRad;
  }
  if (initialScenario.locks.crustRichness !== undefined) {
    persisted.crustRichness = initialScenario.locks.crustRichness;
  }
  if (initialScenario.locks.gateCost !== undefined) {
    persisted.gateCost = initialScenario.locks.gateCost;
  }
  if (initialScenario.locks.salvageRate !== undefined) {
    persisted.salvageRate = initialScenario.locks.salvageRate;
  }
  if (initialScenario.locks.aggroBias !== undefined) {
    persisted.aggroBias = initialScenario.locks.aggroBias;
  }
  if (initialScenario.locks.sprawlPenalty !== undefined) {
    persisted.sprawlPenalty = initialScenario.locks.sprawlPenalty;
  }

  const buildInitialLocalSettings = (): InitialSimSettings => ({
    ignoreRacialTraits: persisted.ignoreRacialTraits,
    preFtlStart: persisted.preFtlStart,
    scenarioModifiers: getScenarioById(persisted.scenarioId).modifiers,
    galaxySize: persisted.galaxySize,
    galaxyShape: persisted.galaxyShape,
    wormholePairs: persisted.wormholePairs,
    crustRichness: persisted.crustRichness,
    gateCost: persisted.gateCost,
    colCostMult: persisted.colCostMult,
    interceptRad: persisted.interceptRad,
    salvageRate: persisted.salvageRate,
    aggroBias: persisted.aggroBias,
    sprawlPenalty: persisted.sprawlPenalty,
    speed: 0,
  });

  // Check URL parameters (?server=http://host:8080&match=<id>) for direct Spectator Mode launch
  // When served over HTTPS (e.g. Vite dev server with TLS), default to same-origin so Vite proxies /api and /ws cleanly without Mixed Content blocks.
  const urlParams = new URLSearchParams(window.location.search);
  const urlServer = urlParams.get('server');
  const urlMatch = urlParams.get('match');
  const defaultServer =
    window.location.protocol === 'https:'
      ? window.location.origin
      : `http://${window.location.hostname || 'localhost'}:8080`;
  let arenaServerUrl = normalizeServerUrl(urlServer ?? defaultServer);
  let activeArenaMatchId: string | null = urlMatch;
  let activeArenaExecMode: 'realtimeAsync' | 'lockstepEpoch' = 'realtimeAsync';

  let transport: SimTransport;
  let initResult;
  let initialMode: TransportMode = 'local';

  if (urlMatch) {
    try {
      const remote = new RemoteArenaTransport(arenaServerUrl, urlMatch);
      initResult = await remote.init();
      transport = remote;
      initialMode = 'remote';
    } catch {
      const local = new LocalWasmTransport();
      initResult = await local.init(randomSeed(), buildInitialLocalSettings());
      transport = local;
      initialMode = 'local';
    }
  } else {
    const local = new LocalWasmTransport();
    initResult = await local.init(randomSeed(), buildInitialLocalSettings());
    transport = local;
    initialMode = 'local';
  }

  const { meta, catalog, config: initialConfig, firstFrame } = initResult;
  let config = initialConfig;

  const canvas = document.getElementById('galaxyCanvas') as HTMLCanvasElement;
  const overlayCanvas = document.getElementById('overlayCanvas') as HTMLCanvasElement;
  const renderer = await GalaxyRenderer.create(canvas, overlayCanvas, meta.worldW, meta.worldH);

  let speed = 0;
  let lastNonZeroSpeed = persisted.speed > 0 ? persisted.speed : 1;
  let hoveredTarget: HitTarget = null;
  let lastHud: HudSnapshot = firstFrame.hud;
  let liveSelectedFleet: FleetView | null = firstFrame.selectedFleet;
  let dataVersion = 1;
  let rafId: number | null = null;
  let renderDirty = true;

  // Scanner field visual settings & interactive Empire Lens state
  let equilibriumMode: EquilibriumMode = persisted.equilibriumMode;
  let contourMode: RangeContourMode = persisted.contourMode;
  let contourOpacity = persisted.contourOpacity / 100;
  let diffractionMode: DiffractionMode = persisted.diffractionMode;
  const hudLensEmpires = new Set<number>();
  let lastLensSig = '';

  const scheduleRender = (): void => {
    renderDirty = true;
    if (rafId === null) {
      rafId = requestAnimationFrame(renderFrame);
    }
  };

  window.addEventListener('resize', () => scheduleRender());
  window.visualViewport?.addEventListener('resize', () => scheduleRender());
  let liveBacking: LiveBufferBacking = {
    planets: firstFrame.planets,
    fleets: firstFrame.fleets,
    debris: firstFrame.debris,
  };
  let liveViews = {
    planetsBuf: new Float32Array(firstFrame.planets, 0, firstFrame.planetsLen),
    fleetsBuf: new Float32Array(firstFrame.fleets, 0, firstFrame.fleetsLen),
    debrisBuf: new Float32Array(firstFrame.debris, 0, firstFrame.debrisLen),
  };
  renderer.setWorldSize(lastHud.worldW, lastHud.worldH);

  // Separate Main-thread (FPS, UI, DRAW) & Worker-thread (TPS, WASM) telemetry
  let debugPerfEnabled = persisted.debugPerf;
  let perfFrames = 0;
  let perfUiSum = 0;
  let perfDrawSum = 0;
  let perfWindowStart = performance.now();
  let workerTps = 0;
  let workerWasmMs = 0;
  let latestPerf = { fps: 60, tps: 0, wasmMs: 0, uiMs: 0, drawMs: 0 };

  interface YearlyTelemetrySample {
    year: number;
    ticks: number;
    fps: number;
    tps: number;
    wasmMs: number;
    drawMs: number;
    fleets: number;
    battles: number;
    invasions: number;
    salvaged: number;
    gateJumps: number;
    empires: {
      planets: number;
      res: number;
      factories: number;
      gates: number;
      kills: number;
      unlockedTechs: number;
      avgTechLv: number;
    }[];
  }

  let debugTelemetryEnabled = persisted.debugTelemetry;
  let telemetrySamples: YearlyTelemetrySample[] = [];
  let lastTelemetryYear = -1;

  let debugHistoryEnabled = persisted.debugHistory;
  let historyBuffer: RenderFrame[] = [];
  let historyViewIndex: number | null = null;
  let lastRecordedTick = -1;

  const activeFrame = (): RenderFrame => {
    if (historyViewIndex !== null && historyBuffer[historyViewIndex]) {
      return historyBuffer[historyViewIndex];
    }
    return { hud: lastHud, ...liveViews };
  };

  const syncHistoryBar = (): void => {
    const total = historyBuffer.length;
    const isLive = historyViewIndex === null;
    const idx = isLive ? Math.max(0, total - 1) : historyViewIndex!;
    const frame = activeFrame();
    ui.updateHistoryBar(debugHistoryEnabled, idx, total, frame.hud.year, isLive);
  };

  const recordHistoryFrame = (hud: HudSnapshot, force = false): void => {
    if (!debugHistoryEnabled) return;
    if (!force && hud.ticks - lastRecordedTick < HISTORY_SAMPLE_EVERY_TICKS) return;
    lastRecordedTick = hud.ticks;
    const archived: RenderFrame = {
      hud: { ...hud, newCombatFx: [], newJumpFx: [] },
      planetsBuf: new Float32Array(liveViews.planetsBuf),
      fleetsBuf: new Float32Array(liveViews.fleetsBuf),
      debrisBuf: new Float32Array(liveViews.debrisBuf),
    };
    historyBuffer.push(archived);
    if (historyBuffer.length > MAX_HISTORY_SNAPSHOTS) {
      historyBuffer.shift();
    }
  };

  const recordYearlyTelemetry = (hud: HudSnapshot, force = false): void => {
    if (!debugTelemetryEnabled) return;
    const yr = Math.floor(hud.year);
    if (!force && yr <= lastTelemetryYear) return;
    lastTelemetryYear = yr;
    telemetrySamples.push({
      year: yr,
      ticks: hud.ticks,
      fps: Number(latestPerf.fps.toFixed(1)),
      tps: Number(workerTps.toFixed(1)),
      wasmMs: Number(workerWasmMs.toFixed(2)),
      drawMs: Number(latestPerf.drawMs.toFixed(2)),
      fleets: hud.fleetCount,
      battles: hud.spaceBattlesCount,
      invasions: hud.invasionsCount,
      salvaged: hud.totalSalvaged,
      gateJumps: hud.gateJumpsCount,
      empires: hud.empires.map((emp) => {
        const avgLv = emp.techLv.reduce((a, b) => a + b, 0) / Math.max(1, emp.techLv.length);
        return {
          planets: emp.stats.planets,
          res: Math.round(emp.stats.res),
          factories: Math.round(emp.stats.factories),
          gates: emp.stats.gates,
          kills: emp.doctrine.kills,
          unlockedTechs: emp.loadout.unlockedCount,
          avgTechLv: Number(avgLv.toFixed(2)),
        };
      }),
    });
    ui.updateTelemetryInfo(telemetrySamples.length, yr);
  };

  const resetTelemetry = (): void => {
    telemetrySamples = [];
    lastTelemetryYear = -1;
    if (debugTelemetryEnabled) {
      recordYearlyTelemetry(lastHud, true);
    } else {
      ui.updateTelemetryInfo(0, null);
    }
  };

  const resetHistory = (): void => {
    historyBuffer = [];
    historyViewIndex = null;
    lastRecordedTick = -1;
    transport.setScrubIndex(null);
    if (debugHistoryEnabled) {
      recordHistoryFrame(lastHud, true);
    }
    syncHistoryBar();
  };

  const computeActiveLens = (
    frame: RenderFrame,
    sel: MapSelection,
  ): { mask: number; activeSet: Set<number> | null; sig: string } => {
    // Auto-lens: when an owned planet is selected, temporarily isolate that empire's scanner field
    if (sel?.kind === 'planet') {
      const ownerOff = sel.index * PLANET_STRIDE + 2;
      if (ownerOff >= 0 && ownerOff < frame.planetsBuf.length) {
        const owner = Math.round(frame.planetsBuf[ownerOff]);
        if (owner > 0) {
          const empIdx = owner - 1;
          return {
            mask: 1 << empIdx,
            activeSet: new Set([empIdx]),
            sig: `auto:${empIdx}`,
          };
        }
      }
    }

    // Manual HUD multi-select lens
    if (hudLensEmpires.size > 0) {
      let mask = 0;
      for (const idx of hudLensEmpires) {
        mask |= 1 << idx;
      }
      const sig = `hud:${mask}`;
      return { mask, activeSet: hudLensEmpires, sig };
    }

    // Global view: all empires visible
    return { mask: 0xffff, activeSet: null, sig: 'all' };
  };

  const syncLensUi = (frame: RenderFrame, sel: MapSelection): number => {
    const lens = computeActiveLens(frame, sel);
    if (lens.sig !== lastLensSig) {
      lastLensSig = lens.sig;
      ui.setEmpireLensState(lens.activeSet);
    }
    return lens.mask;
  };

  const applySelection = (sel: MapSelection): void => {
    ui.setSelection(sel);
    syncLensUi(activeFrame(), sel);
    const fleetId = sel?.kind === 'fleet' ? sel.id : null;
    transport.setSelectedFleet(fleetId);
    if (fleetId === null) {
      liveSelectedFleet = null;
      scheduleRender();
    } else {
      void transport.getFleetById(fleetId).then((fl) => {
        if (ui.getSelection()?.kind === 'fleet') {
          liveSelectedFleet = fl;
          scheduleRender();
        }
      });
    }
  };

  let handleTransportFrame!: (msg: TransportFrame) => void;

  const refreshArenaMatches = async (serverUrl: string, preferredMatchId?: string): Promise<void> => {
    arenaServerUrl = normalizeServerUrl(serverUrl);
    ui.setArenaServerUrl(arenaServerUrl);
    try {
      // Replay playbacks are driven from the Replays drawer, not listed among live matches.
      const list = (await fetchArenaMatches(arenaServerUrl)).filter((m) => !m.replayOf);
      ui.setArenaMatchList(list, preferredMatchId ?? activeArenaMatchId ?? undefined);
      const seats = await fetchMcpSeats(arenaServerUrl);
      ui.setMcpSeats(seats, preferredMatchId ?? activeArenaMatchId ?? list[0]?.matchId ?? null);
      if (list.length === 0) {
        ui.setArenaConnectionState('disconnected', 'Connected to server • No active matches yet');
      }
    } catch (err) {
      ui.setArenaMatchList([]);
      ui.setArenaConnectionState(
        'error',
        `Server unreachable (${err instanceof Error ? err.message : 'network error'})`,
      );
    }
  };

  // Single status handler for remote matches (the transport keeps only one handler, so the
  // pre-init and post-init registrations must do the same work).
  let stopRecordingAtReplayEnd = false;
  const handleArenaStatus = (summary: ArenaMatchSummary): void => {
    if (stopRecordingAtReplayEnd && summary.replayOf && summary.status === 'Finished') {
      stopRecordingAtReplayEnd = false;
      // Give the last frames a moment to reach the recording, then save the file.
      setTimeout(() => liveRecorder.stop(), 1500);
    }
    if (summary.executionMode) {
      activeArenaExecMode = summary.executionMode;
    }
    if (summary.paused !== undefined) {
      const srvSpeed = summary.paused ? 0 : (summary.speedMult ?? 1);
      speed = srvSpeed;
      if (srvSpeed > 0) lastNonZeroSpeed = srvSpeed;
      ui.setActiveSpeedButton(srvSpeed);
    }
    ui.updateArenaStatus(summary);
    replayPanel.updateSummary(summary);
    void fetchMcpSeats(arenaServerUrl).then((seats) => {
      ui.setMcpSeats(seats, activeArenaMatchId);
    });
  };

  const refreshReplays = async (serverUrl: string): Promise<void> => {
    replayPanel.setListMessage('Loading…');
    try {
      replayPanel.setReplays(await fetchReplays(normalizeServerUrl(serverUrl)));
    } catch (err) {
      replayPanel.setListMessage(
        `Server unreachable (${err instanceof Error ? err.message : 'network error'})`,
      );
    }
  };

  const bindTransportHandlers = (t: SimTransport): void => {
    t.onFrame((msg) => handleTransportFrame(msg));
    t.onArenaFeed?.((ev) => ui.appendArenaFeedEvent(ev));
    t.onArenaStatus?.((summary) => handleArenaStatus(summary));
    t.onConnectionState?.((state, msg) => ui.setArenaConnectionState(state, msg));
  };

  const connectToRemoteArena = async (serverUrl: string, matchId: string): Promise<void> => {
    arenaServerUrl = normalizeServerUrl(serverUrl);
    activeArenaMatchId = matchId;
    ui.setTransportMode('remote');
    ui.setArenaServerUrl(arenaServerUrl);
    ui.clearArenaFeed();
    ui.setArenaConnectionState('connecting', `Connecting to match ${matchId}...`);

    const nextTransport = new RemoteArenaTransport(arenaServerUrl, matchId);
    nextTransport.onArenaFeed((ev) => ui.appendArenaFeedEvent(ev));
    nextTransport.onArenaStatus((summary) => handleArenaStatus(summary));
    nextTransport.onConnectionState((state, msg) => ui.setArenaConnectionState(state, msg));
    nextTransport.controlErrorHandler = (msg) => {
      replayPanel.setHint(msg);
      ui.setStatus(`⚠ ${msg}`);
    };

    try {
      const res = await nextTransport.init();
      const prev = transport;
      transport = nextTransport;
      prev.dispose();

      bindTransportHandlers(transport);
      hudLensEmpires.clear();
      applySelection(null);
      handleTransportFrame(res.firstFrame);
      void fetchMcpSeats(arenaServerUrl).then((seats) => {
        ui.setMcpSeats(seats, activeArenaMatchId);
      });

      // Update URL query string cleanly for shareable Spectator links
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('server', arenaServerUrl);
      nextUrl.searchParams.set('match', matchId);
      window.history.replaceState({}, '', nextUrl.toString());
    } catch (err) {
      nextTransport.dispose();
      ui.setArenaConnectionState(
        'error',
        err instanceof Error ? err.message : 'Failed to connect to match',
      );
    }
  };

  const switchToLocalWasm = async (): Promise<void> => {
    ui.setTransportMode('local');
    replayPanel.updateSummary(null);
    if (transport.mode === 'local') return;

    const nextTransport = new LocalWasmTransport();
    const res = await nextTransport.init(randomSeed(), buildInitialLocalSettings());
    const prev = transport;
    transport = nextTransport;
    prev.dispose();

    bindTransportHandlers(transport);
    hudLensEmpires.clear();
    applySelection(null);
    handleTransportFrame(res.firstFrame);

    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.delete('server');
    nextUrl.searchParams.delete('match');
    window.history.replaceState({}, '', nextUrl.toString());
  };

  const ui = new UiController(meta, catalog, config, {
    onSpeedPreselect: (s) => {
      lastNonZeroSpeed = s;
      replayPanel.preselectSpeed(s);
    },
    onSpeedChange: (newSpeed) => {
      speed = newSpeed;
      persisted.speed = newSpeed;
      persistSettings();
      if (newSpeed > 0) lastNonZeroSpeed = newSpeed;
      if (newSpeed === 0) {
        workerTps = 0;
        workerWasmMs = 0;
        if (debugPerfEnabled) {
          const f = activeFrame();
          ui.updatePerfHud(
          true,
          renderer.backendName,
          0,
          0,
          0,
          0,
          0,
          f.hud.planetCount,
          f.hud.fleetCount,
          renderer.drawnInstanceCount,
          undefined,
          f.hud.secondaryColonyCount ?? 0,
        );
        }
      }
      if (newSpeed > 0 && historyViewIndex !== null) {
        historyViewIndex = null;
        dataVersion++;
        transport.setScrubIndex(null);
        ui.update(lastHud, true);
        syncHistoryBar();
      }
      transport.setSpeed(newSpeed);
      scheduleRender();
    },
    onStepTick: () => {
      speed = 0;
      persisted.speed = 0;
      persistSettings();
      ui.setActiveSpeedButton(0);
      historyViewIndex = null;
      transport.setScrubIndex(null);
      transport.step(1);
    },
    onReset: () => {
      hudLensEmpires.clear();
      applySelection(null);
      transport.newGalaxy(randomSeed());
    },
    onParamChange: (key, value) => {
      if (key === 'ignoreRacialTraits') persisted.ignoreRacialTraits = value !== 0;
      else if (key === 'preFtlStart') persisted.preFtlStart = value !== 0;
      else if (key === 'wormholePairs') persisted.wormholePairs = value;
      else if (key === 'crustRichness') persisted.crustRichness = value;
      else if (key === 'gateCost') persisted.gateCost = value;
      else if (key === 'colCostMult') persisted.colCostMult = value;
      else if (key === 'interceptRad') persisted.interceptRad = value;
      else if (key === 'salvageRate') persisted.salvageRate = value;
      else if (key === 'aggroBias') persisted.aggroBias = value;
      else if (key === 'sprawlPenalty') persisted.sprawlPenalty = value;
      persistSettings();
      transport.updateConfig(key, value, randomSeed());
    },
    onScenarioChange: (scenarioId: ScenarioId) => {
      const scen = getScenarioById(scenarioId);
      persisted.scenarioId = scen.id;

      // Apply scenario defaults first (editable suggestions)
      if (scen.defaults.galaxySize) persisted.galaxySize = scen.defaults.galaxySize;
      if (scen.defaults.galaxyShape) persisted.galaxyShape = scen.defaults.galaxyShape;
      if (scen.defaults.wormholePairs !== undefined) persisted.wormholePairs = scen.defaults.wormholePairs;
      if (scen.defaults.crustRichness !== undefined) persisted.crustRichness = scen.defaults.crustRichness;
      if (scen.defaults.gateCost !== undefined) persisted.gateCost = scen.defaults.gateCost;
      if (scen.defaults.interceptRad !== undefined) persisted.interceptRad = scen.defaults.interceptRad;
      if (scen.defaults.salvageRate !== undefined) persisted.salvageRate = scen.defaults.salvageRate;
      if (scen.defaults.aggroBias !== undefined) persisted.aggroBias = scen.defaults.aggroBias;
      if (scen.defaults.sprawlPenalty !== undefined) persisted.sprawlPenalty = scen.defaults.sprawlPenalty;

      // Enforce scenario locks (exact or minimum bounds)
      persisted.galaxySize = clampGalaxySizeForScenario(persisted.galaxySize, scen);
      if (scen.locks.galaxyShape) persisted.galaxyShape = scen.locks.galaxyShape;
      if (scen.locks.wormholePairs !== undefined) {
        persisted.wormholePairs = scen.locks.wormholePairs;
      } else if (
        scen.locks.minWormholePairs !== undefined &&
        persisted.wormholePairs < scen.locks.minWormholePairs
      ) {
        persisted.wormholePairs = scen.locks.minWormholePairs;
      }
      if (scen.locks.crustRichness !== undefined) persisted.crustRichness = scen.locks.crustRichness;
      if (scen.locks.gateCost !== undefined) persisted.gateCost = scen.locks.gateCost;
      if (scen.locks.interceptRad !== undefined) persisted.interceptRad = scen.locks.interceptRad;
      if (scen.locks.salvageRate !== undefined) persisted.salvageRate = scen.locks.salvageRate;
      if (scen.locks.aggroBias !== undefined) persisted.aggroBias = scen.locks.aggroBias;
      if (scen.locks.sprawlPenalty !== undefined) persisted.sprawlPenalty = scen.locks.sprawlPenalty;

      persistSettings();
      ui.applyPersistedSettings({ ...persisted, speed });
      hudLensEmpires.clear();
      applySelection(null);
      transport.applyScenario({
        seed: randomSeed(),
        modifiers: scen.modifiers,
        galaxySize: persisted.galaxySize,
        galaxyShape: persisted.galaxyShape,
        wormholePairs: persisted.wormholePairs,
        crustRichness: persisted.crustRichness,
        gateCost: persisted.gateCost,
        colCostMult: persisted.colCostMult,
        interceptRad: persisted.interceptRad,
        salvageRate: persisted.salvageRate,
        aggroBias: persisted.aggroBias,
        sprawlPenalty: persisted.sprawlPenalty,
      });
    },
    onGalaxyChange: (size, shape) => {
      persisted.galaxySize = size as GalaxySize;
      persisted.galaxyShape = shape as GalaxyShape;
      persistSettings();
      hudLensEmpires.clear();
      applySelection(null);
      transport.newGalaxy(randomSeed(), size, shape);
    },
    onSelectObject: (sel) => {
      applySelection(sel);
    },
    onFocusWorldRegion: (minX, minY, maxX, maxY, rightInsetPx) => {
      renderer.focusOnWorldRegion(minX, minY, maxX, maxY, rightInsetPx);
      scheduleRender();
    },
    onLaunchRaces: (races) => {
      hudLensEmpires.clear();
      applySelection(null);
      transport.setRaces(races, randomSeed());
    },
    onToggleEmpireLens: (empIndex) => {
      if (hudLensEmpires.has(empIndex)) {
        hudLensEmpires.delete(empIndex);
      } else {
        hudLensEmpires.add(empIndex);
      }
      // If a planet auto-lens is active, clear planet selection so manual HUD selection takes immediate effect
      const curSel = ui.getSelection();
      if (curSel?.kind === 'planet') {
        applySelection(null);
      } else {
        syncLensUi(activeFrame(), curSel);
        scheduleRender();
      }
    },
    onEquilibriumModeChange: (mode) => {
      equilibriumMode = mode;
      persisted.equilibriumMode = mode;
      persistSettings();
      scheduleRender();
    },
    onContourModeChange: (mode) => {
      contourMode = mode;
      persisted.contourMode = mode;
      persistSettings();
      scheduleRender();
    },
    onContourOpacityChange: (opacity) => {
      contourOpacity = opacity;
      persisted.contourOpacity = Math.round(opacity * 100);
      persistSettings();
      scheduleRender();
    },
    onDiffractionModeChange: (mode) => {
      diffractionMode = mode;
      persisted.diffractionMode = mode;
      persistSettings();
      scheduleRender();
    },
    onThemeChange: (theme) => {
      persisted.uiTheme = theme;
      persistSettings();
      scheduleRender();
    },
    onShowEventLogToggle: (enabled) => {
      persisted.showEventLog = enabled;
      persistSettings();
    },
    onDebugPerfToggle: (enabled) => {
      debugPerfEnabled = enabled;
      persisted.debugPerf = enabled;
      persistSettings();
      transport.setProfiling(enabled);
      perfFrames = 0;
      perfUiSum = 0;
      perfDrawSum = 0;
      perfWindowStart = performance.now();
      const f = activeFrame();
      ui.updatePerfHud(
        enabled,
        renderer.backendName,
        latestPerf.fps,
        workerTps,
        workerWasmMs,
        0,
        latestPerf.drawMs,
        f.hud.planetCount,
        f.hud.fleetCount,
        renderer.drawnInstanceCount,
        f.hud.stepProfile,
        f.hud.secondaryColonyCount ?? 0,
      );
    },
    onDebugHistoryToggle: (enabled) => {
      debugHistoryEnabled = enabled;
      persisted.debugHistory = enabled;
      persistSettings();
      if (enabled) {
        historyBuffer = [];
        historyViewIndex = null;
        lastRecordedTick = -1;
        transport.setScrubIndex(null);
        recordHistoryFrame(lastHud, true);
      } else {
        historyBuffer = [];
        historyViewIndex = null;
        transport.setScrubIndex(null);
        ui.update(lastHud, true);
      }
      syncHistoryBar();
    },
    onDebugTelemetryToggle: (enabled) => {
      debugTelemetryEnabled = enabled;
      persisted.debugTelemetry = enabled;
      persistSettings();
      if (enabled) {
        telemetrySamples = [];
        lastTelemetryYear = -1;
        recordYearlyTelemetry(lastHud, true);
      }
    },
    onCopyTelemetry: () => {
      const payload = {
        meta: {
          galaxySize: config.galaxySize,
          galaxyShape: config.galaxyShape,
          mapSeed: lastHud.mapSeed,
          worldW: lastHud.worldW,
          worldH: lastHud.worldH,
          planets: lastHud.planetCount,
          empires: lastHud.empires.map((e) => ({
            id: e.id,
            name: e.name,
            prt: e.prt,
            lrtMask: e.lrtMask,
            color: e.color,
          })),
        },
        samples: telemetrySamples,
      };
      const text = JSON.stringify(payload, null, 2);
      void copyTextToClipboard(text).then((ok) => {
        if (ok) {
          ui.setStatus(`✓ Copied ${telemetrySamples.length} yearly telemetry samples to clipboard!`);
        } else {
          downloadJsonFile(`sistars-telemetry-${lastHud.mapSeed}.json`, text);
          ui.setStatus(`⬇ Clipboard blocked on HTTP — downloaded telemetry JSON (${telemetrySamples.length} yrs)!`);
        }
      });
    },
    onClearTelemetry: () => {
      resetTelemetry();
      ui.setStatus('Cleared telemetry log.');
    },
    onHistoryScrub: (index) => {
      if (historyBuffer.length === 0) return;
      const clamped = Math.max(0, Math.min(historyBuffer.length - 1, index));
      speed = 0;
      workerTps = 0;
      workerWasmMs = 0;
      ui.setActiveSpeedButton(0);
      transport.setPaused(true);
      transport.setScrubIndex(clamped);
      renderer.clearFx();
      historyViewIndex = clamped;
      dataVersion++;
      ui.update(activeFrame().hud, true);
      syncHistoryBar();
      scheduleRender();
    },
    onHistoryStep: (delta) => {
      if (historyBuffer.length === 0) return;
      const current = historyViewIndex === null ? historyBuffer.length - 1 : historyViewIndex;
      const next = Math.max(0, Math.min(historyBuffer.length - 1, current + delta));
      speed = 0;
      workerTps = 0;
      workerWasmMs = 0;
      ui.setActiveSpeedButton(0);
      transport.setPaused(true);
      transport.setScrubIndex(next);
      renderer.clearFx();
      historyViewIndex = next;
      dataVersion++;
      ui.update(activeFrame().hud, true);
      syncHistoryBar();
      scheduleRender();
    },
    onHistoryLive: () => {
      historyViewIndex = null;
      dataVersion++;
      transport.setScrubIndex(null);
      ui.update(lastHud, true);
      syncHistoryBar();
      scheduleRender();
    },
    getPlanetDetail: (index) => transport.getPlanetDetail(index),
    getStarSystem: (index) => transport.getStarSystem(index),
    getAstrographyCatalog: (filter, sortBy, limit) =>
      transport.getAstrographyCatalog(filter, sortBy, limit),
    getFleetById: (id) => transport.getFleetById(id),
    getDebrisDetail: (index) => transport.getDebrisDetail(index),
    getPlanetFleets: (index) => transport.getPlanetFleets(index),
    getReportsSnapshot: () => transport.getReportsSnapshot(),
    getPowerHistory: () => transport.getPowerHistory(),
    onTransportModeChange: (mode) => {
      if (mode === 'local') {
        void switchToLocalWasm();
      } else {
        ui.setTransportMode('remote');
        void refreshArenaMatches(arenaServerUrl);
      }
    },
    onArenaRefreshMatches: (serverUrl) => {
      void refreshArenaMatches(serverUrl);
    },
    onArenaConnect: (serverUrl, matchId) => {
      void connectToRemoteArena(serverUrl, matchId);
    },
    onArenaDeleteMatch: (serverUrl, matchId) => {
      arenaServerUrl = normalizeServerUrl(serverUrl);
      void deleteArenaMatch(arenaServerUrl, matchId).then(async (ok) => {
        if (ok) {
          if (activeArenaMatchId === matchId) {
            activeArenaMatchId = null;
          }
          ui.setStatus(`🗑 Deleted Arena match ${matchId}`);
          await refreshArenaMatches(arenaServerUrl);
        }
      });
    },
    onArenaAbortMatch: (serverUrl, matchId) => {
      arenaServerUrl = normalizeServerUrl(serverUrl);
      void abortArenaMatch(arenaServerUrl, matchId).then(async (ok) => {
        ui.setStatus(ok ? `⏹ Aborted Arena match ${matchId}` : `⚠ Failed to abort Arena match ${matchId}`);
        await refreshArenaMatches(arenaServerUrl);
      });
    },
    onArenaToggleExecMode: () => {
      if (transport.mode !== 'remote') return;
      const nextMode = activeArenaExecMode === 'realtimeAsync' ? 'lockstepEpoch' : 'realtimeAsync';
      activeArenaExecMode = nextMode;
      transport.setExecutionMode?.(nextMode);
    },
    onArenaBindMcpSeat: (serverUrl, seatName, matchId, empireIdx) => {
      arenaServerUrl = normalizeServerUrl(serverUrl);
      void bindMcpSeat(arenaServerUrl, seatName, matchId, empireIdx).then(async (ok) => {
        if (ok) {
          await refreshArenaMatches(arenaServerUrl, activeArenaMatchId ?? undefined);
        }
      });
    },
    onArenaForceStart: (serverUrl, matchId) => {
      arenaServerUrl = normalizeServerUrl(serverUrl);
      void forceStartArenaMatch(arenaServerUrl, matchId).then(async (ok) => {
        if (ok) {
          await refreshArenaMatches(arenaServerUrl, matchId);
        }
      });
    },
    onArenaCreateMatch: async (serverUrl, opts, initialSpeed) => {
      arenaServerUrl = normalizeServerUrl(serverUrl);
      ui.setArenaConnectionState('connecting', 'Creating Arena match...');
      const created = await createArenaMatch(arenaServerUrl, opts);
      await refreshArenaMatches(arenaServerUrl, created.matchId);
      await connectToRemoteArena(arenaServerUrl, created.matchId);
      speed = initialSpeed;
      if (initialSpeed > 0) lastNonZeroSpeed = initialSpeed;
      ui.setActiveSpeedButton(initialSpeed);
      return created;
    },
    onLabAction: (action) => {
      if (action === 'copyjson') {
        void transport.exportStateJson().then((json) => {
          void copyTextToClipboard(json).then((ok) => {
            if (ok) {
              ui.setStatus('✓ Copied state JSON to clipboard!');
            } else {
              downloadJsonFile(`sistars-state-${lastHud.mapSeed}.json`, json);
              ui.setStatus('⬇ Clipboard blocked on HTTP — downloaded state JSON!');
            }
          });
        });
        return;
      }

      if (transport.mode === 'remote') {
        ui.setStatus('Tournament & Co-Evolution lab tools are only available in Local WASM mode.');
        return;
      }

      if (action === 'tournament') {
        const numGames = 30;
        ui.setStatus(`🏆 Running ${numGames}-map Monte Carlo tournament...`);
        void transport.runTournament(numGames, 1200, randomSeed()).then((res) => {
          if (!res) return;
          ui.updateWinRateBar(res, lastHud);
          const summary = lastHud.empires
            .map((e, i) => `${e.name.slice(0, 4)} ${res.winRates[i] ?? 0}%`)
            .join(' | ');
          ui.setStatus(`✓ Tournament (${res.numGames} maps): ${summary}`);
        });
        return;
      }

      if (action === 'coevolve') {
        ui.setStatus('🧬 Co-evolution: training budgets, fleet classes & 6 tech fields...');
        void transport.trainAi(randomSeed(), randomSeed()).then((res) => {
          if (!res) return;
          ui.updateWinRateBar(res.tournament, lastHud);
          const summary = lastHud.empires
            .map((e, i) => `${e.name.slice(0, 4)} ${res.tournament.winRates[i] ?? 0}%`)
            .join(' | ');
          ui.setStatus(`✓ Generation #${res.dnaGeneration}! ${summary}`);
        });
      }
    },
  });

  // Replays drawer: list recorded matches and drive a server-side playback.
  const replayPanel = new ReplayPanel({
    onRefresh: (serverUrl) => {
      void refreshReplays(serverUrl);
    },
    onPlay: (serverUrl, sourceMatchId) => {
      const server = normalizeServerUrl(serverUrl);
      replayPanel.setHint(`Starting playback of ${sourceMatchId}…`);
      void startReplayPlayback(server, sourceMatchId)
        .then(async (res) => {
          replayPanel.setHint('');
          await connectToRemoteArena(server, res.matchId);
        })
        .catch((err: unknown) => {
          replayPanel.setHint(
            `Could not start playback: ${err instanceof Error ? err.message : 'network error'}`,
          );
        });
    },
    onRecord: (serverUrl, sourceMatchId, recSpeed) => {
      const server = normalizeServerUrl(serverUrl);
      const tabCapture = recSelect('recSource') === 'tab';
      replayPanel.setHint(`Loading ${sourceMatchId} for recording…`);
      void (async () => {
        try {
          if (liveRecorder.recording) liveRecorder.stop();
          // Screen-share permission needs the fresh click, so a tab capture starts first.
          if (tabCapture) await startRecording(`sistars_replay_${sourceMatchId}`);
          const res = await startReplayPlayback(server, sourceMatchId);
          await connectToRemoteArena(server, res.matchId);
          if (!tabCapture) await startRecording(`sistars_replay_${sourceMatchId}`);
          stopRecordingAtReplayEnd = true;
          speed = recSpeed;
          lastNonZeroSpeed = recSpeed;
          ui.setActiveSpeedButton(recSpeed);
          transport.setSpeed(recSpeed);
          replayPanel.setHint('');
        } catch (err) {
          replayPanel.setHint(`Could not record: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    },
    onDownload: (serverUrl, sourceMatchId) => {
      const a = document.createElement('a');
      a.href = replayDownloadUrl(serverUrl, sourceMatchId);
      a.download = `match_${sourceMatchId}.replay.jsonl.gz`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    onPause: () => {
      transport.setPaused(true);
      ui.setActiveSpeedButton(0);
    },
    onResume: (s) => {
      transport.setSpeed(s);
      ui.setActiveSpeedButton(s);
    },
    onStep: () => {
      transport.step(1);
    },
    onSpeed: (s) => {
      transport.setSpeed(s);
      ui.setActiveSpeedButton(s);
    },
    onPreselect: (s) => {
      lastNonZeroSpeed = s;
      ui.preselectSpeed(s);
    },
    onSeek: (tick) => {
      if (transport instanceof RemoteArenaTransport) {
        transport.seek(tick);
      }
    },
    onStop: () => {
      const id = activeArenaMatchId;
      if (!id) return;
      if (stopRecordingAtReplayEnd && liveRecorder.recording) {
        stopRecordingAtReplayEnd = false;
        liveRecorder.stop();
      }
      void deleteArenaMatch(arenaServerUrl, id).then(async (ok) => {
        if (!ok) {
          replayPanel.setHint('Could not stop the playback on the server.');
          return;
        }
        activeArenaMatchId = null;
        replayPanel.updateSummary(null);
        ui.setArenaConnectionState('disconnected', 'Replay stopped');
        await refreshArenaMatches(arenaServerUrl);
      });
    },
  });
  replayPanel.setServerUrl(arenaServerUrl);

  // Live REC: record the map (or the whole tab) to a video file.
  const recButtons = [document.getElementById('btnRec'), document.getElementById('btnRecPanel')].filter(
    (b): b is HTMLElement => b !== null,
  );
  const recStatusEl = document.getElementById('recStatus');
  const recHintEl = document.getElementById('recHint');
  const fmtClock = (ms: number): string => {
    const t = Math.floor(ms / 1000);
    const mm = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
    const ss = String(t % 60).padStart(2, '0');
    return t >= 3600 ? `${Math.floor(t / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
  };
  let lastRecSummary = '';
  const liveRecorder = new LiveRecorder(
    canvas,
    overlayCanvas,
    () => {
      const names = lastHud.empires.map((e) => e.name).join(' vs ');
      return `Year ${lastHud.year.toFixed(1)}${names ? ` · ${names}` : ''}`;
    },
    (st) => {
      for (const b of recButtons) {
        b.classList.toggle('recording', st.recording || st.finishing);
        b.textContent = st.finishing
          ? '⏳ Saving…'
          : st.recording
            ? `⏹ ${fmtClock(st.elapsedMs)}`
            : b.id === 'btnRec'
              ? '⏺'
              : '⏺ Start recording';
      }
      if (recStatusEl) {
        const secs = st.elapsedMs / 1000;
        const mbps = secs > 2 ? ((st.bytes * 8) / secs / 1e6).toFixed(1) : '…';
        const fps = secs > 2 ? (st.frames / secs).toFixed(0) : '…';
        const codec = st.mimeType.replace(/^video\//, '').replace(';codecs=', ' ');
        // Warn when the encoder cannot keep up (frames dropped), with what to change.
        const dropPct = st.frames + st.dropped > 0 ? (st.dropped * 100) / (st.frames + st.dropped) : 0;
        if (recHintEl && (st.recording || st.finishing)) {
          recHintEl.textContent =
            dropPct > 5 && st.frames + st.dropped > 60
              ? `⚠ ${dropPct.toFixed(0)}% of frames dropped: the encoder cannot keep up. Try MP4 · H.264, 30 FPS or a lower resolution.`
              : '';
        }
        if (st.recording) {
          lastRecSummary = `${fmtClock(st.elapsedMs)} · ${mbps} Mb/s · ${fps} fps${
            st.dropped > 0 ? ` (${st.dropped} dropped)` : ''
          } · ${codec}`;
        }
        const mb = `${(st.bytes / (1024 * 1024)).toFixed(1)} MB`;
        // After Stop the last numbers stay visible, so the result can be checked.
        recStatusEl.textContent = st.finishing
          ? `Encoding the last frames and saving ${mb}…`
          : st.recording
            ? `● ${mb} · ${lastRecSummary}`
            : lastRecSummary
              ? `✓ Saved ${mb} · ${lastRecSummary}`
              : '';
      }
    },
    (msg) => {
      if (recHintEl) recHintEl.textContent = msg;
      ui.setStatus(`⚠ ${msg}`);
    },
  );
  const recSelect = (id: string): string =>
    (document.getElementById(id) as HTMLSelectElement | null)?.value ?? '';
  const startRecording = async (base: string): Promise<void> => {
    if (recHintEl) recHintEl.textContent = '';
    try {
      await liveRecorder.start(
        {
          source: (recSelect('recSource') || 'map') as RecordSource,
          height: Number(recSelect('recHeight') || 1080),
          fps: Number(recSelect('recFps') || 30),
          // "q:high"/"q:max" = constant quality; the bitrate is only a fallback then.
          bitsPerSecond: recSelect('recBitrate').startsWith('q:')
            ? 40_000_000
            : Number(recSelect('recBitrate') || 8_000_000),
          constantQuality: recSelect('recBitrate') === 'q:max'
            ? 'max'
            : recSelect('recBitrate') === 'q:high'
              ? 'high'
              : undefined,
          format: recSelect('recFormat') === 'mp4' ? 'mp4' : 'webm',
        },
        base,
      );
      // A tab recording captures everything visible: close the drawer the user started it from.
      if (recSelect('recSource') === 'tab') ui.closeAllDrawers();
      scheduleRender();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (recHintEl) recHintEl.textContent = `Recording failed: ${msg}`;
      ui.setStatus(`⚠ Recording failed: ${msg}`);
      throw err;
    }
  };
  const toggleRecording = (): void => {
    if (liveRecorder.recording) {
      stopRecordingAtReplayEnd = false;
      liveRecorder.stop();
      return;
    }
    const base = activeArenaMatchId ? `sistars_${activeArenaMatchId}` : 'sistars_local';
    void startRecording(base).catch(() => {});
  };
  // Remember recording settings and replay speed in this browser.
  const REC_SETTINGS_KEY = 'sistars.recSettings';
  const REC_SELECT_IDS = ['recSource', 'recHeight', 'recFps', 'recFormat', 'recBitrate'];
  try {
    const saved = JSON.parse(localStorage.getItem(REC_SETTINGS_KEY) ?? '{}') as Record<string, string>;
    for (const id of REC_SELECT_IDS) {
      const sel = document.getElementById(id) as HTMLSelectElement | null;
      if (sel && saved[id] && [...sel.options].some((o) => o.value === saved[id])) sel.value = saved[id];
    }
    const sp = Number(saved.replaySpeed);
    if (sp > 0) replayPanel.preselectSpeed(sp);
  } catch {
    // storage unavailable: defaults
  }
  const saveRecSettings = (): void => {
    try {
      const out: Record<string, string> = { replaySpeed: String(replayPanel.currentSpeed()) };
      for (const id of REC_SELECT_IDS) out[id] = recSelect(id);
      localStorage.setItem(REC_SETTINGS_KEY, JSON.stringify(out));
    } catch {
      // ignore
    }
  };
  for (const id of REC_SELECT_IDS) document.getElementById(id)?.addEventListener('change', saveRecSettings);
  document.getElementById('drawerReplay')?.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('[data-replay-speed]')) saveRecSettings();
  });
  document.getElementById('replaySpeedCustom')?.addEventListener('change', () => setTimeout(saveRecSettings, 0));

  for (const b of recButtons) {
    if (!recordingSupported()) {
      (b as HTMLButtonElement).disabled = true;
      b.title = 'Video recording is not supported in this browser';
    }
    b.addEventListener('click', toggleRecording);
  }
  document.getElementById('tabReplays')?.addEventListener('click', () => {
    replayPanel.setServerUrl(arenaServerUrl);
    void refreshReplays(replayPanel.serverUrl());
  });

  // Receive frame buffers from active transport (Local WASM Worker or Remote Arena WebSocket)
  handleTransportFrame = (msg: TransportFrame) => {
    replayPanel.updateTick(msg.hud.ticks, msg.hud.year);
    const prev = liveBacking;
    liveBacking = {
      planets: msg.planets,
      fleets: msg.fleets,
      debris: msg.debris,
    };
    liveViews = {
      planetsBuf: new Float32Array(msg.planets, 0, msg.planetsLen),
      fleetsBuf: new Float32Array(msg.fleets, 0, msg.fleetsLen),
      debrisBuf: new Float32Array(msg.debris, 0, msg.debrisLen),
    };
    // Return previous ArrayBuffers to Local WASM worker (no-op for Remote Arena)
    transport.returnBuffers(prev.planets, prev.fleets, prev.debris);

    if (msg.config) {
      config = msg.config;
      ui.setConfig(config);
    }
    if (msg.resetVisuals) {
      renderer.clearFx();
    }

    lastHud = msg.hud;
    liveSelectedFleet = msg.selectedFleet;
    workerTps = msg.tps;
    workerWasmMs = msg.wasmMs;
    dataVersion++;

    renderer.setWorldSize(lastHud.worldW, lastHud.worldH);
    renderer.ingestFx(lastHud);

    const u0 = debugPerfEnabled ? performance.now() : 0;
    if (msg.resetHistory) {
      resetHistory();
      resetTelemetry();
      ui.update(activeFrame().hud, true);
    } else if (historyViewIndex === null) {
      recordHistoryFrame(lastHud);
      recordYearlyTelemetry(lastHud);
      ui.update(lastHud, (speed === 0 && msg.stepsDone > 0) || transport.mode === 'remote');
      if (debugHistoryEnabled) syncHistoryBar();
    }
    if (debugPerfEnabled) {
      perfUiSum += performance.now() - u0;
    }
    scheduleRender();
  };

  bindTransportHandlers(transport);

  // Auto Screenshot Studio (inside Replays drawer)
  let pendingMapShotResolve: ((blob: Blob | null) => void) | null = null;
  const waitForDataVersionAdvance = (prevVer: number, timeoutMs = 4000): Promise<void> =>
    new Promise((resolve) => {
      const start = performance.now();
      const poll = () => {
        if (dataVersion > prevVer || performance.now() - start >= timeoutMs) {
          resolve();
          return;
        }
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });

  interface StudioSessionBackup {
    transport: SimTransport;
    liveBacking: LiveBufferBacking;
    liveViews: typeof liveViews;
    lastHud: HudSnapshot;
    config: typeof config;
    liveSelectedFleet: FleetView | null;
    historyBuffer: RenderFrame[];
    historyViewIndex: number | null;
    telemetrySamples: YearlyTelemetrySample[];
    lastTelemetryYear: number;
    lastRecordedTick: number;
    hudLensEmpires: number[];
    speed: number;
    camera: { zoom: number; panX: number; panY: number };
    persisted: PersistedSettings;
  }
  let studioBackup: StudioSessionBackup | null = null;
  let studioSandboxTransport: LocalWasmTransport | null = null;

  initScreenshotStudio({
    beginStudioSession: async () => {
      if (studioBackup) return;
      const origTransport = transport;
      const origSpeed = speed;
      origTransport.setSpeed(0);
      origTransport.onFrame(() => {});

      studioBackup = {
        transport: origTransport,
        liveBacking,
        liveViews,
        lastHud,
        config,
        liveSelectedFleet,
        historyBuffer: [...historyBuffer],
        historyViewIndex,
        telemetrySamples: [...telemetrySamples],
        lastTelemetryYear,
        lastRecordedTick,
        hudLensEmpires: Array.from(hudLensEmpires),
        speed: origSpeed,
        camera: renderer.getCameraState(),
        persisted: { ...persisted },
      };

      const sandbox = new LocalWasmTransport();
      const res = await sandbox.init(4242, buildInitialLocalSettings());
      studioSandboxTransport = sandbox;
      transport = sandbox;
      // Swap in empty dummy buffers so handleTransportFrame never returns/detaches the user's ArrayBuffers
      liveBacking = {
        planets: new ArrayBuffer(0),
        fleets: new ArrayBuffer(0),
        debris: new ArrayBuffer(0),
      };
      bindTransportHandlers(sandbox);
      speed = 0;
      ui.setActiveSpeedButton(0);
      hudLensEmpires.clear();
      applySelection(null);
      handleTransportFrame(res.firstFrame);
    },
    endStudioSession: async () => {
      if (!studioBackup) return;
      const b = studioBackup;
      studioBackup = null;

      if (studioSandboxTransport) {
        studioSandboxTransport.dispose();
        studioSandboxTransport = null;
      }

      transport = b.transport;
      liveBacking = b.liveBacking;
      liveViews = b.liveViews;
      lastHud = b.lastHud;
      config = b.config;
      liveSelectedFleet = b.liveSelectedFleet;
      historyBuffer = b.historyBuffer;
      historyViewIndex = b.historyViewIndex;
      telemetrySamples = b.telemetrySamples;
      lastTelemetryYear = b.lastTelemetryYear;
      lastRecordedTick = b.lastRecordedTick;
      hudLensEmpires.clear();
      for (const e of b.hudLensEmpires) hudLensEmpires.add(e);
      Object.assign(persisted, b.persisted);
      speed = b.speed;

      bindTransportHandlers(transport);
      renderer.clearFx();
      renderer.setWorldSize(lastHud.worldW, lastHud.worldH);
      renderer.setCameraState(b.camera);
      ui.setConfig(config);
      ui.applyTheme(b.persisted.uiTheme);
      ui.applyPersistedSettings({ ...persisted, speed });
      ui.setActiveSpeedButton(speed);
      ui.update(activeFrame().hud, true);
      if (debugHistoryEnabled) syncHistoryBar();
      transport.setSpeed(speed);
      dataVersion++;
      scheduleRender();
    },
    prepareLocalGalaxy: async (size, shape, seed) => {
      speed = 0;
      ui.setActiveSpeedButton(0);
      transport.setSpeed(0);
      historyViewIndex = null;
      transport.setScrubIndex(null);
      hudLensEmpires.clear();
      applySelection(null);
      persisted.galaxySize = size;
      persisted.galaxyShape = shape;
      const prevVer = dataVersion;
      transport.newGalaxy(seed, size, shape);
      await waitForDataVersionAdvance(prevVer, 5000);
      scheduleRender();
    },
    stepTicks: async (ticks) => {
      if (ticks <= 0) return;
      speed = 0;
      ui.setActiveSpeedButton(0);
      transport.setSpeed(0);
      let remaining = ticks;
      while (remaining > 0) {
        const batch = Math.min(remaining, 250);
        const prevVer = dataVersion;
        transport.step(batch);
        await waitForDataVersionAdvance(prevVer, 10000);
        remaining -= batch;
      }
      scheduleRender();
    },
    setTheme: (theme) => {
      ui.applyTheme(theme);
    },
    setEmpireLens: (empireId) => {
      hudLensEmpires.clear();
      if (empireId !== null) hudLensEmpires.add(empireId);
      scheduleRender();
    },
    selectPlanet: (planetIdx) => {
      if (planetIdx === null) {
        applySelection(null);
      } else {
        applySelection({ kind: 'planet', index: planetIdx });
      }
      scheduleRender();
    },
    resetCamera: () => {
      renderer.resetCamera();
      scheduleRender();
    },
    zoomToCenter: (zoom) => {
      renderer.setCameraState({ zoom, panX: 0, panY: 0 });
      scheduleRender();
    },
    focusActiveFrontline: () => {
      const pBuf = liveViews.planetsBuf;
      const pCount = Math.floor(pBuf.length / PLANET_STRIDE);
      let bestX = lastHud.worldW * 0.5;
      let bestY = lastHud.worldH * 0.5;
      let bestScore = -1;
      // Find the busiest colonized frontier (multiple empires + Stargates + nearby colonized worlds)
      const owned: { x: number; y: number; owner: number; hasGate: boolean }[] = [];
      for (let i = 0; i < pCount; i++) {
        const off = i * PLANET_STRIDE;
        const owner = pBuf[off + 2];
        if (owner > 0) {
          const flags = Math.round(pBuf[off + 5]);
          owned.push({ x: pBuf[off], y: pBuf[off + 1], owner, hasGate: (flags & 1) !== 0 });
        }
      }
      const radius = Math.min(lastHud.worldW, lastHud.worldH) * 0.16;
      const r2 = radius * radius;
      for (let i = 0; i < owned.length; i++) {
        const a = owned[i];
        let localCount = 0;
        let rivalCount = 0;
        let gateCount = a.hasGate ? 2 : 0;
        for (let j = 0; j < owned.length; j++) {
          const b = owned[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          if (dx * dx + dy * dy <= r2) {
            localCount++;
            if (b.owner !== a.owner) rivalCount++;
            if (b.hasGate) gateCount++;
          }
        }
        const score = localCount + rivalCount * 3.5 + gateCount * 2.5;
        if (score > bestScore) {
          bestScore = score;
          bestX = a.x;
          bestY = a.y;
        }
      }
      const span = Math.min(lastHud.worldW, lastHud.worldH) * 0.105;
      renderer.focusOnWorldRegion(bestX - span, bestY - span * 0.6, bestX + span, bestY + span * 0.6);
      scheduleRender();
    },
    findSystemWithComet: async () => {
      const limit = Math.min(40, Math.max(1, lastHud.planetCount));
      let bestIdx = 0;
      let bestScore = -1;
      for (let i = 0; i < limit; i++) {
        const sys = await transport.getStarSystem(i);
        if (!sys) continue;
        const hasComet = sys.bodies.some((b) => b.bodyType === 'Comet');
        const beltCount = sys.bodies.filter(
          (b) => b.bodyType === 'AsteroidBelt' || b.bodyType === 'KuiperBelt',
        ).length;
        const hasBinary = Boolean(sys.companionStar);
        const moons = sys.bodies.reduce((acc, b) => acc + (b.moons?.length ?? 0), 0);
        const score =
          (hasComet ? 100 : 0) +
          (hasBinary ? 35 : 0) +
          beltCount * 10 +
          Math.min(10, sys.bodies.length) * 3 +
          Math.min(8, moons);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
        if (hasComet && hasBinary) break;
      }
      return bestIdx;
    },
    findBestCombatFleetId: async () => {
      const rep = await transport.getReportsSnapshot();
      const fleets = rep.fleets ?? [];
      let bestId: number | null = null;
      let bestScore = -1;
      for (const fl of fleets) {
        const typeBonus =
          fl.type === 'battleship' ? 400 : fl.type === 'cruiser' ? 260 : fl.type === 'bomber' ? 180 : 40;
        const score = typeBonus + fl.power;
        if (score > bestScore) {
          bestScore = score;
          bestId = fl.id;
        }
      }
      return bestId;
    },
    openDrawer: (drawerId) => {
      ui.openDrawerById(drawerId);
    },
    openFleetForShot: (fleetId, mode) => ui.openFleetForShot(fleetId, mode),
    captureFleetCanvasPng: () => ui.captureFleetCanvasPng(),
    closeFleetView: () => {
      ui.closeFleetView();
    },
    clearSelection: () => {
      hudLensEmpires.clear();
      applySelection(null);
      scheduleRender();
    },
    closeAllDrawers: () => {
      ui.closeAllDrawers();
    },
    openReplaysDrawer: () => {
      const drawer = document.getElementById('drawerReplay');
      if (drawer && !drawer.classList.contains('open')) {
        document.getElementById('tabReplays')?.click();
      }
    },
    captureGalaxyMapPng: () =>
      new Promise<Blob | null>((resolve) => {
        pendingMapShotResolve = resolve;
        scheduleRender();
      }),
    openOrreryForSystem: (planetIdx, focusPrimary) =>
      ui.openOrreryForSystem(planetIdx, focusPrimary),
    captureOrreryPng: () => ui.captureOrreryPng(),
    openPlanetGlobeForSystem: (planetIdx) => ui.openPlanetGlobeForSystem(planetIdx),
    capturePlanetGlobePng: () => ui.capturePlanetGlobePng(),
    captureActiveModalPng: () => ui.captureActiveModalPng(),
    closeSystemView: () => {
      ui.closeSystemView();
    },
  });

  // Camera zoom (wheel + 2-finger pinch), pan (mouse drag + 1-finger drag),
  // reset (dblclick / Home / 0) & object tap/click
  const activePointers = new Map<number, { x: number; y: number }>();
  let dragMoved = false;
  let wasPinching = false;
  let primaryPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      renderer.zoomAt(e.clientX, e.clientY, factor);
      scheduleRender();
    },
    { passive: false },
  );

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 1) {
      primaryPointerId = e.pointerId;
      dragMoved = false;
      wasPinching = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
    } else if (activePointers.size >= 2) {
      wasPinching = true;
      dragMoved = true;
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      if (activePointers.size === 2) {
        const entries = Array.from(activePointers.entries());
        const other = entries[0][0] === e.pointerId ? entries[1][1] : entries[0][1];
        const prev = activePointers.get(e.pointerId)!;

        const prevMidX = (prev.x + other.x) * 0.5;
        const prevMidY = (prev.y + other.y) * 0.5;
        const prevDist = Math.hypot(prev.x - other.x, prev.y - other.y);

        const nextMidX = (e.clientX + other.x) * 0.5;
        const nextMidY = (e.clientY + other.y) * 0.5;
        const nextDist = Math.hypot(e.clientX - other.x, e.clientY - other.y);

        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        renderer.panBy(nextMidX - prevMidX, nextMidY - prevMidY);
        if (prevDist > 8 && nextDist > 8) {
          renderer.zoomAt(nextMidX, nextMidY, nextDist / prevDist);
        }
        scheduleRender();
        return;
      }

      if (activePointers.size === 1 && primaryPointerId === e.pointerId) {
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        const threshold = e.pointerType === 'touch' ? 6 : 3;
        if (!dragMoved && Math.hypot(dx, dy) > threshold) {
          dragMoved = true;
        }
        if (dragMoved) {
          renderer.panBy(dx, dy);
          dragStartX = e.clientX;
          dragStartY = e.clientY;
          canvas.style.cursor = 'grabbing';
          scheduleRender();
        }
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        return;
      }

      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }

    if (e.pointerType === 'mouse') {
      const nextHit = renderer.hitTest(e.clientX, e.clientY, activeFrame());
      const changed =
        hoveredTarget?.kind !== nextHit?.kind ||
        (hoveredTarget && nextHit && hoveredTarget.index !== nextHit.index);
      hoveredTarget = nextHit;
      canvas.style.cursor = hoveredTarget !== null ? 'pointer' : 'crosshair';
      if (changed) scheduleRender();
    }
  });

  const handlePointerEnd = (e: PointerEvent): void => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);

    if (activePointers.size === 1) {
      const [remId, remPos] = activePointers.entries().next().value as [
        number,
        { x: number; y: number },
      ];
      primaryPointerId = remId;
      dragStartX = remPos.x;
      dragStartY = remPos.y;
      return;
    }

    if (activePointers.size === 0) {
      if (!dragMoved && !wasPinching && e.type === 'pointerup') {
        const hit = renderer.hitTest(e.clientX, e.clientY, activeFrame());
        if (!hit) {
          applySelection(null);
        } else if (hit.kind === 'fleet') {
          void transport.getFleetByIndex(hit.index).then((fl) => {
            applySelection(fl ? { kind: 'fleet', id: fl.id } : null);
          });
        } else {
          applySelection(hit);
        }
      }
      primaryPointerId = null;
      wasPinching = false;
      dragMoved = false;
      canvas.style.cursor = hoveredTarget !== null ? 'pointer' : 'crosshair';
    }
  };

  window.addEventListener('pointerup', handlePointerEnd);
  window.addEventListener('pointercancel', handlePointerEnd);

  canvas.addEventListener('dblclick', (e) => {
    const hit = renderer.hitTest(e.clientX, e.clientY, activeFrame());
    if (hit?.kind === 'planet') {
      applySelection(hit);
      void ui.openSystemView(hit.index);
      return;
    }
    renderer.resetCamera();
    scheduleRender();
  });

  window.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Home' || e.key === '0') {
      renderer.resetCamera();
      scheduleRender();
      return;
    }
    if (e.code !== 'Space') return;
    e.preventDefault();
    if (speed > 0) {
      speed = 0;
      persisted.speed = 0;
      persistSettings();
      workerTps = 0;
      workerWasmMs = 0;
      ui.setActiveSpeedButton(0);
      transport.setSpeed(0);
      if (debugPerfEnabled) {
        const f = activeFrame();
        ui.updatePerfHud(
          true,
          renderer.backendName,
          0,
          0,
          0,
          0,
          0,
          f.hud.planetCount,
          f.hud.fleetCount,
          renderer.drawnInstanceCount,
          undefined,
          f.hud.secondaryColonyCount ?? 0,
        );
      }
    } else {
      speed = lastNonZeroSpeed;
      persisted.speed = speed;
      persistSettings();
      ui.setActiveSpeedButton(speed);
      if (historyViewIndex !== null) {
        historyViewIndex = null;
        dataVersion++;
        transport.setScrubIndex(null);
        ui.update(lastHud, true);
        syncHistoryBar();
      }
      transport.setSpeed(speed);
      scheduleRender();
    }
  });

  ui.applyPersistedSettings({ ...persisted, speed: 0 });
  ui.setActiveSpeedButton(0);
  ui.setArenaServerUrl(arenaServerUrl);
  ui.setTransportMode(initialMode);
  if (initialMode === 'remote') {
    void refreshArenaMatches(arenaServerUrl, activeArenaMatchId ?? undefined);
  }
  if (debugPerfEnabled) {
    transport.setProfiling(true);
    ui.updatePerfHud(
      true,
      renderer.backendName,
      0,
      0,
      0,
      0,
      0,
      lastHud.planetCount,
      lastHud.fleetCount,
      renderer.drawnInstanceCount,
      lastHud.stepProfile,
      lastHud.secondaryColonyCount ?? 0,
    );
  }
  if (debugHistoryEnabled) {
    recordHistoryFrame(lastHud, true);
    syncHistoryBar();
  }
  if (debugTelemetryEnabled) {
    recordYearlyTelemetry(lastHud, true);
  }
  ui.update(lastHud, true);

  // Demand-driven 60 FPS render loop on Main Thread:
  // Stops completely (0% CPU & 0% GPU) when paused and idle!
  const renderFrame = (): void => {
    rafId = null;
    if (!renderDirty && !renderer.hasActiveFx) {
      // Nothing changed: only a running map recording may need a (throttled) frame.
      if (liveRecorder.recording) {
        if (!liveRecorder.frameDue()) {
          rafId = requestAnimationFrame(renderFrame);
          return;
        }
      } else {
        return;
      }
    }
    renderDirty = false;

    const cur = activeFrame();
    const sel = ui.getSelection();
    const selectedFleet = sel?.kind === 'fleet' && historyViewIndex === null ? liveSelectedFleet : null;
    const empireMask = syncLensUi(cur, sel);
    const fieldSettings: ScannerFieldSettings = {
      equilibriumMode,
      contourMode,
      contourOpacity,
      empireMask,
      diffractionMode,
    };

    const measurePerf = debugPerfEnabled || debugTelemetryEnabled;
    const d0 = measurePerf ? performance.now() : 0;
    // Skip rendering the 10k-star galaxy map underneath full-screen 3D modals so Three.js gets 100% GPU smoothly
    if (!ui.isFullModalOpen() || pendingMapShotResolve !== null || liveRecorder.recording) {
      renderer.draw(
        cur,
        config.crustRichness,
        sel,
        hoveredTarget,
        selectedFleet,
        dataVersion,
        fieldSettings,
        config.galaxyShape,
      );
    }
    // Copy the freshly drawn map into a running "map" recording (must be the same task).
    // Never let a recording problem stop the render loop.
    try {
      liveRecorder.captureFrame();
    } catch (err) {
      console.warn('[REC] frame capture failed:', err);
    }

    // Synchronous WebGPU + overlay PNG capture for Auto Screenshot Studio
    if (pendingMapShotResolve) {
      const resolveShot = pendingMapShotResolve;
      pendingMapShotResolve = null;
      try {
        const srcW = canvas.width || overlayCanvas.width;
        const srcH = canvas.height || overlayCanvas.height;
        if (srcW > 0 && srcH > 0) {
          // Cap width to 1920px so Retina/4K displays produce crisp, GitHub-friendly PNGs (~1-2 MB)
          const scale = srcW > 1920 ? 1920 / srcW : 1;
          const w = Math.max(1, Math.round(srcW * scale));
          const h = Math.max(1, Math.round(srcH * scale));
          const off = document.createElement('canvas');
          off.width = w;
          off.height = h;
          const octx = off.getContext('2d');
          if (octx) {
            octx.imageSmoothingEnabled = true;
            octx.imageSmoothingQuality = 'high';
            octx.fillStyle = '#05070d';
            octx.fillRect(0, 0, w, h);
            if (canvas.width > 0 && canvas.height > 0) {
              octx.drawImage(canvas, 0, 0, w, h);
            }
            if (overlayCanvas.width > 0 && overlayCanvas.height > 0) {
              octx.drawImage(overlayCanvas, 0, 0, w, h);
            }
            off.toBlob((blob) => resolveShot(blob), 'image/png');
          } else {
            resolveShot(null);
          }
        } else {
          resolveShot(null);
        }
      } catch (err) {
        console.warn('[SHOT] map capture failed:', err);
        resolveShot(null);
      }
    }

    if (measurePerf) {
      perfDrawSum += performance.now() - d0;
      perfFrames += 1;

      const now = performance.now();
      const elapsed = now - perfWindowStart;
      if (elapsed >= 250) {
        const sec = elapsed / 1000;
        latestPerf = {
          fps: perfFrames / sec,
          tps: workerTps,
          wasmMs: workerWasmMs,
          uiMs: perfUiSum / perfFrames,
          drawMs: perfDrawSum / perfFrames,
        };
        if (debugPerfEnabled) {
          ui.updatePerfHud(
            true,
            renderer.backendName,
            latestPerf.fps,
            workerTps,
            workerWasmMs,
            latestPerf.uiMs,
            latestPerf.drawMs,
            cur.hud.planetCount,
            cur.hud.fleetCount,
            renderer.drawnInstanceCount,
            cur.hud.stepProfile,
            cur.hud.secondaryColonyCount ?? 0,
          );
        }
        perfFrames = 0;
        perfUiSum = 0;
        perfDrawSum = 0;
        perfWindowStart = now;
      }
    }

    // Keep animating only while ephemeral FX are fading out or another render was requested
    // While recording, keep drawing every frame so a paused match still yields video frames.
    if (renderer.hasActiveFx || renderDirty || liveRecorder.recording) {
      rafId = requestAnimationFrame(renderFrame);
    }
  };

  scheduleRender();
}

void bootstrap();
