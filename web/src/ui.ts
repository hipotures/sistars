import { drawPowerChart } from './renderer';
import { IsolatedObject3DRenderer, SystemOrreryRenderer } from './orreryRenderer';
import {
  galaxySizeRank,
  getScenarioById,
  SCENARIOS,
  type ScenarioDef,
  type ScenarioId,
} from './scenarios';
import { ShipPreviewRenderer, type ShipViewMode } from './shipRenderer';
import type { PersistedSettings, UiTheme } from './settingsStorage';
import {
  renderProceduralThumbnailTo2d,
} from './systemRenderer';
import {
  formatWorldTypeTitle,
  getWorldsmithSurvey,
  setActiveWorldsmithSystem,
} from './worldsmithBridge';
import {
  formatAstrophysicalMass,
  formatAstrophysicalRadius,
  type ArenaFeedEvent,
  ArenaMatchSummary,
  type AstrographyCatalogView,
  type AstrographyFilter,
  type AstrographySort,
  CreateArenaMatchOptions,
  CreateArenaMatchResponse,
  DebrisFieldView,
  type DiffractionMode,
  Doctrine,
  EngineMeta,
  EquilibriumMode,
  FleetClass,
  FleetView,
  HudSnapshot,
  MapSelection,
  PlanetView,
  MoonView,
  RaceDef,
  RangeContourMode,
  ReportsSnapshot,
  SimConfig,
  StarSystemView,
  StarView,
  SystemBodyView,
  TechCatalogView,
  TournamentResult,
  TransportMode,
} from './types';

type ReportTab = 'planets' | 'fleets' | 'starbases' | 'stargates' | 'wormholes' | 'debris';
type PlanetSortKey = 'id' | 'owner' | 'gate' | 'hab' | 'pop' | 'fac' | 'iron' | 'bora' | 'germ' | 'res' | 'def';
type FleetSortKey = 'id' | 'emp' | 'label' | 'route' | 'power' | 'dist' | 'eta';
type StarbaseSortKey = 'id' | 'owner' | 'tier' | 'hp' | 'dock' | 'orbiting';
type StargateSortKey = 'id' | 'owner' | 'tech' | 'def' | 'res';
type WormholeSortKey = 'id' | 'span';
type DebrisSortKey = 'id' | 'total' | 'iron' | 'bora' | 'germ' | 'ttl';
type LabAction = 'tournament' | 'coevolve' | 'copyjson';

const ASC_DEFAULT_SORT_KEYS = new Set(['id', 'owner', 'emp', 'label', 'tech', 'route']);

export interface UiCallbacks {
  onSpeedChange: (speed: number) => void;
  /** A speed was picked while paused: remember it for ▶ without resuming. */
  onSpeedPreselect: (speed: number) => void;
  onStepTick: () => void;
  onReset: () => void;
  onParamChange: (key: string, value: number) => void;
  onScenarioChange: (scenarioId: ScenarioId) => void;
  onGalaxyChange: (size: string, shape: string) => void;
  onLabAction: (action: LabAction) => void;
  onSelectObject: (sel: MapSelection) => void;
  onFocusWorldRegion: (
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    rightInsetPx: number,
  ) => void;
  onLaunchRaces: (races: RaceDef[]) => void;
  onToggleEmpireLens: (empIndex: number) => void;
  onEquilibriumModeChange: (mode: EquilibriumMode) => void;
  onContourModeChange: (mode: RangeContourMode) => void;
  onContourOpacityChange: (opacity: number) => void;
  onDiffractionModeChange: (mode: DiffractionMode) => void;
  onThemeChange?: (theme: UiTheme) => void;
  onShowEventLogToggle: (enabled: boolean) => void;
  onDebugPerfToggle: (enabled: boolean) => void;
  onDebugHistoryToggle: (enabled: boolean) => void;
  onDebugTelemetryToggle: (enabled: boolean) => void;
  onCopyTelemetry: () => void;
  onClearTelemetry: () => void;
  onHistoryScrub: (index: number) => void;
  onHistoryStep: (delta: number) => void;
  onHistoryLive: () => void;
  getPlanetDetail: (index: number) => Promise<PlanetView | null>;
  getStarSystem: (index: number) => Promise<StarSystemView | null>;
  getAstrographyCatalog: (
    filter: AstrographyFilter,
    sortBy: AstrographySort,
    limit?: number,
  ) => Promise<AstrographyCatalogView | null>;
  getFleetById: (id: number) => Promise<FleetView | null>;
  getDebrisDetail: (index: number) => Promise<DebrisFieldView | null>;
  getPlanetFleets: (index: number) => Promise<FleetView[]>;
  getReportsSnapshot: () => Promise<ReportsSnapshot>;
  getPowerHistory: () => Promise<number[][]>;
  onTransportModeChange?: (mode: TransportMode) => void;
  onArenaRefreshMatches?: (serverUrl: string) => void;
  onArenaConnect?: (serverUrl: string, matchId: string) => void;
  onArenaDeleteMatch?: (serverUrl: string, matchId: string) => void;
  onArenaAbortMatch?: (serverUrl: string, matchId: string) => void;
  onArenaToggleExecMode?: () => void;
  onArenaBindMcpSeat?: (serverUrl: string, seatName: string, matchId: string | null, empireIdx?: number) => void;
  onArenaForceStart?: (serverUrl: string, matchId: string) => void;
  onArenaCreateMatch?: (
    serverUrl: string,
    opts: CreateArenaMatchOptions,
    initialSpeed: number,
  ) => Promise<CreateArenaMatchResponse | null>;
}

const CUSTOM_RACES_STORAGE_KEY = 'sistars.customRaces.v1';

const FLEET_LABELS: Record<FleetClass, string> = {
  col: '● Colonizer',
  cruiser: '▲ Cruiser',
  battleship: '◆ Battleship',
  bomber: '★ Bomber',
  freight: '■ Freighter',
};

const DRAWER_IDS = [
  'drawerRaces',
  'drawerTech',
  'drawerStats',
  'drawerReports',
  'drawerAstrography',
  'drawerSettings',
  'drawerArenaNew',
  'drawerReplay',
] as const;
const DRAWER_TAB_MAP: Partial<Record<(typeof DRAWER_IDS)[number], string>> = {
  drawerRaces: 'tabRaces',
  drawerTech: 'tabTech',
  drawerStats: 'tabStats',
  drawerReports: 'tabReports',
  drawerAstrography: 'tabAstrography',
  drawerSettings: 'tabSettings',
  drawerReplay: 'tabReplays',
};

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
}

function shortPrt(prt: string): string {
  return prt.replace(/^PRT_/, '');
}

function formatCompact(n: number): string {
  const v = Math.round(n);
  if (v < 1000) return String(v);
  if (v < 10_000) return `${(v / 1000).toFixed(1)}k`;
  if (v < 1_000_000) return `${Math.round(v / 1000)}k`;
  if (v < 10_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  return `${Math.round(v / 1_000_000)}M`;
}

function doctrinePreset(focus: string): Doctrine {
  const base: Doctrine = {
    facShare: 0.48,
    shipShare: 0.24,
    techShare: 0.16,
    colPopReq: 0.32,
    distExp: 1.5,
    qualExp: 1.5,
    cruiserShare: 0.4,
    bshipShare: 0.35,
    bomberShare: 0.25,
    interceptBias: 0.55,
    techAlloc: [0.17, 0.17, 0.17, 0.17, 0.16, 0.16],
    kills: 0,
    gates: 0,
    lastFit: 0,
    winRate: 0,
  };
  if (focus === 'industry') {
    return { ...base, facShare: 0.54, shipShare: 0.20, techShare: 0.14, bshipShare: 0.45, cruiserShare: 0.30, bomberShare: 0.25, techAlloc: [0.22, 0.14, 0.14, 0.24, 0.10, 0.16] };
  }
  if (focus === 'expansion') {
    return { ...base, facShare: 0.46, shipShare: 0.28, techShare: 0.14, colPopReq: 0.25, distExp: 1.9, cruiserShare: 0.50, bshipShare: 0.30, bomberShare: 0.20, techAlloc: [0.14, 0.14, 0.28, 0.18, 0.14, 0.12] };
  }
  if (focus === 'warfare') {
    return { ...base, facShare: 0.42, shipShare: 0.34, techShare: 0.14, cruiserShare: 0.30, bshipShare: 0.45, bomberShare: 0.25, interceptBias: 0.70, techAlloc: [0.16, 0.28, 0.16, 0.22, 0.10, 0.08] };
  }
  if (focus === 'science') {
    return { ...base, facShare: 0.44, shipShare: 0.20, techShare: 0.26, cruiserShare: 0.30, bshipShare: 0.25, bomberShare: 0.45, techAlloc: [0.22, 0.20, 0.16, 0.14, 0.16, 0.12] };
  }
  return base;
}

function isTechUnlocked(bits: number[], techId: number): boolean {
  const word = techId >>> 5;
  const bit = techId & 31;
  return ((bits[word] ?? 0) & (1 << bit)) !== 0;
}

export class UiController {
  private readonly meta: EngineMeta;
  private readonly catalog: TechCatalogView;
  private readonly callbacks: UiCallbacks;

  private reportSort: {
    planets: { key: PlanetSortKey; asc: boolean };
    fleets: { key: FleetSortKey; asc: boolean };
    starbases: { key: StarbaseSortKey; asc: boolean };
    stargates: { key: StargateSortKey; asc: boolean };
    wormholes: { key: WormholeSortKey; asc: boolean };
    debris: { key: DebrisSortKey; asc: boolean };
  } = {
    planets: { key: 'res', asc: false },
    fleets: { key: 'id', asc: false },
    starbases: { key: 'tier', asc: false },
    stargates: { key: 'res', asc: false },
    wormholes: { key: 'id', asc: true },
    debris: { key: 'total', asc: false },
  };
  private reportPage: Record<ReportTab, number> = {
    planets: 0,
    fleets: 0,
    starbases: 0,
    stargates: 0,
    wormholes: 0,
    debris: 0,
  };
  private reportPageSize = 100;
  private reportTotalRows = 0;
  private fleetReportFilter: 'all' | 'flight' | 'orbiting' = 'all';
  private selection: MapSelection = null;
  private debrisWrecksExpanded = false;
  private planetFleetsExpanded = false;
  private inspectorBackTarget: { selection: MapSelection; x: number; y: number; label: string } | null = null;
  private lastDebrisPos: { index: number; x: number; y: number } | null = null;
  private pendingInspectorDrilldown = false;
  private lastHud: HudSnapshot | null = null;
  private lastReports: ReportsSnapshot | null = null;
  private lastConfig: SimConfig;
  private lastHudSignature = '';
  private lastEventsSignature = '';
  private lastHudUpdateMs = 0;
  private lastDrawerUpdateMs = 0;
  private lastDrawerFleetCount = -1;
  private inspectorReqSeq = 0;
  private reportsInFlight = false;
  private powerHistoryInFlight = false;
  private astrographyFilter: AstrographyFilter = 'all';
  private astrographySort: AstrographySort = 'id';
  private astrographyReqSeq = 0;
  private astrographyLastKey = '';
  private showEventLog = true;
  private currentSpeed = 1;
  private lastNonZeroSpeed = 1;

  private customRaces: RaceDef[] = [];
  private selectedRaceIds: Set<string>;
  private activeTechTab: 'overview' | 'browser' = 'overview';
  private activeReportTab: ReportTab = 'planets';
  private activeLensEmpires: Set<number> | null = null;
  private activeTheme: UiTheme = 'tactical';
  private activeContourMode: RangeContourMode = 'subtle';
  private lastNonZeroContourOpacity = 22;

  // Procedural 3D globe (Inspector) & Star System View modal state
  private readonly sysPreviewRenderer: IsolatedObject3DRenderer;
  private readonly sysOrreryRenderer: SystemOrreryRenderer;
  private activeModalSystem: StarSystemView | null = null;
  private activeModalOrbitFleets: FleetView[] = [];
  private activeModalStarbaseTier = 0;
  private sysMassScale = 3;
  private activeModalSelection: 'star' | 'star2' | { bodyIdx: number; moonIdx: number | null } = {
    bodyIdx: 0,
    moonIdx: null,
  };
  private lastSystemStripKey = '';
  private modalReqSeq = 0;
  private lastInspectorRefreshMs = 0;
  private lastModalRefreshMs = 0;
  private modalRefreshInFlight = false;

  // 3D Spaceship preview (Fleet Inspector) & Fleet View modal state
  private readonly inspShipRenderer: ShipPreviewRenderer;
  private readonly modalShipRenderer: ShipPreviewRenderer;
  private activeModalFleetId: number | null = null;
  private fleetModalReqSeq = 0;

  constructor(
    meta: EngineMeta,
    catalog: TechCatalogView,
    initialConfig: SimConfig,
    callbacks: UiCallbacks,
  ) {
    this.meta = meta;
    this.catalog = catalog;
    this.lastConfig = initialConfig;
    this.callbacks = callbacks;

    this.customRaces = this.loadCustomRaces();
    this.selectedRaceIds = new Set(this.catalog.classicRaces.map((r) => r.id));
    this.sysPreviewRenderer = new IsolatedObject3DRenderer(
      getEl<HTMLCanvasElement>('sysPreviewCanvas'),
    );
    window.setTimeout(() => this.sysPreviewRenderer.prewarmWorldsmith(), 2500);
    this.sysOrreryRenderer = new SystemOrreryRenderer(
      getEl<HTMLCanvasElement>('sysOrreryCanvas'),
      {
        onInspectBody: (which) => {
          this.setSystemModalTab('bodies');
          this.selectModalItem(which);
        },
        onInspectFleet: (fleetId) => {
          void this.openFleetView(fleetId);
        },
        onFocusChange: (label, target) => {
          getEl('sysOrreryFocusBadge').textContent = label;
          getEl('btnOrreryOverview').classList.toggle('active', target === 'overview');
          const isPrimaryFocused =
            this.activeModalSystem !== null &&
            typeof target === 'object' &&
            target.moonIdx === null &&
            target.bodyIdx === this.activeModalSystem.primaryIndex;
          getEl('btnOrreryPrimary').classList.toggle('active', isPrimaryFocused);
          getEl('btnOrreryInspect').style.display = target === 'overview' ? 'none' : 'inline-flex';
        },
        onHoverChange: (text) => {
          const el = getEl('sysOrreryHoverBadge');
          if (text) {
            el.textContent = text;
            el.style.display = 'block';
          } else {
            el.style.display = 'none';
          }
        },
      },
    );
    this.inspShipRenderer = new ShipPreviewRenderer(
      getEl<HTMLCanvasElement>('inspShipCanvas'),
      false,
    );
    this.modalShipRenderer = new ShipPreviewRenderer(
      getEl<HTMLCanvasElement>('fleetPreviewCanvas'),
      true,
    );

    this.initStaticControls();
    this.bindEvents();
    this.bindArenaEvents();
    this.renderRaceRoster();
  }

  public setConfig(cfg: SimConfig): void {
    this.lastConfig = cfg;
    getEl<HTMLInputElement>('p_ignoreRacialTraits').checked = cfg.ignoreRacialTraits;
    getEl<HTMLInputElement>('p_preFtlStart').checked = Boolean(cfg.preFtlStart);
    getEl<HTMLSelectElement>('p_galaxySize').value = cfg.galaxySize;
    getEl<HTMLSelectElement>('p_galaxyShape').value = cfg.galaxyShape;
  }

  public applyScenarioLocks(scenario: ScenarioDef): void {
    getEl<HTMLSelectElement>('p_scenario').value = scenario.id;
    getEl('scenarioDesc').textContent = scenario.description;
    getEl('scenarioBadges').innerHTML = scenario.highlights
      .map((h) => `<span class="scenario-chip">${h}</span>`)
      .join('');

    const hudTag = getEl('hudScenarioTag');
    if (scenario.id === 'standard') {
      hudTag.style.display = 'none';
      hudTag.textContent = '';
    } else {
      hudTag.style.display = 'inline-block';
      hudTag.textContent = `⚑ ${scenario.shortTag}`;
      hudTag.title = scenario.description;
    }

    const setBadge = (id: string, text: string | null) => {
      const el = document.getElementById(`lock_${id}`);
      if (!el) return;
      if (text) {
        el.textContent = text;
        el.classList.add('visible');
      } else {
        el.textContent = '';
        el.classList.remove('visible');
      }
    };

    const locks = scenario.locks;

    // Galaxy size lock (exact or min)
    const sizeSelect = getEl<HTMLSelectElement>('p_galaxySize');
    sizeSelect.disabled = locks.galaxySize !== undefined;
    const minRank = locks.minGalaxySize ? galaxySizeRank(locks.minGalaxySize) : -1;
    Array.from(sizeSelect.options).forEach((opt) => {
      const r = galaxySizeRank(opt.value as typeof scenario.locks.galaxySize & string);
      opt.disabled = minRank >= 0 && r < minRank;
    });
    setBadge(
      'galaxySize',
      locks.galaxySize
        ? '🔒 Locked'
        : locks.minGalaxySize
          ? `🔒 ≥ ${locks.minGalaxySize[0].toUpperCase()}${locks.minGalaxySize.slice(1)}`
          : null,
    );

    // Galaxy shape lock
    const shapeSelect = getEl<HTMLSelectElement>('p_galaxyShape');
    shapeSelect.disabled = locks.galaxyShape !== undefined;
    setBadge('galaxyShape', locks.galaxyShape ? '🔒 Locked' : null);

    // Wormhole pairs lock (exact or min)
    const whSlider = getEl<HTMLInputElement>('p_wormholePairs');
    const minWh = locks.minWormholePairs ?? 0;
    whSlider.min = String(minWh);
    whSlider.disabled = locks.wormholePairs !== undefined;
    document.querySelectorAll<HTMLButtonElement>('[data-wh-preset]').forEach((btn) => {
      const val = Number(btn.dataset.whPreset ?? 0);
      btn.disabled = locks.wormholePairs !== undefined || val < minWh;
    });
    setBadge(
      'wormholePairs',
      locks.wormholePairs !== undefined
        ? '🔒 Locked'
        : locks.minWormholePairs !== undefined
          ? `🔒 ≥ ${locks.minWormholePairs}`
          : null,
    );

    // Simple numeric slider locks
    const sliderLocks: [string, number | undefined, string | null][] = [
      ['crustRichness', locks.crustRichness, null],
      [
        'gateCost',
        locks.gateCost,
        !scenario.modifiers.allowStargates ? '🔒 Stargates off' : null,
      ],
      ['interceptRad', locks.interceptRad, null],
      ['salvageRate', locks.salvageRate, null],
      ['aggroBias', locks.aggroBias, null],
      ['sprawlPenalty', locks.sprawlPenalty, null],
    ];
    for (const [key, exactVal, extraBadge] of sliderLocks) {
      const inp = document.getElementById(`p_${key}`) as HTMLInputElement | null;
      const locked = exactVal !== undefined || extraBadge !== null;
      if (inp) inp.disabled = locked;
      setBadge(key, extraBadge ?? (exactVal !== undefined ? '🔒 Locked' : null));
    }
  }

  public applyTheme(theme: UiTheme): void {
    this.activeTheme = theme;
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll<HTMLButtonElement>('[data-ui-theme]').forEach((b) => {
      b.classList.toggle('active', b.dataset.uiTheme === theme);
    });
  }

  public applyPersistedSettings(s: PersistedSettings): void {
    this.applyTheme(s.uiTheme);
    // Map & Scanner Field
    document.querySelectorAll<HTMLButtonElement>('[data-eq-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.eqMode === s.equilibriumMode);
    });
    this.activeContourMode = s.contourMode;
    document.querySelectorAll<HTMLButtonElement>('[data-contour-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.contourMode === s.contourMode);
    });
    const pct = Math.max(0, Math.min(80, Math.round(s.contourOpacity)));
    if (pct > 0) this.lastNonZeroContourOpacity = pct;
    getEl<HTMLInputElement>('p_contourOpacity').value = String(pct);
    getEl('v_contourOpacity').textContent = `${pct}%`;
    document.querySelectorAll<HTMLButtonElement>('[data-diffraction-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.diffractionMode === s.diffractionMode);
    });

    // World Rules & Galaxy Generator
    const scen = getScenarioById(s.scenarioId);
    this.applyScenarioLocks(scen);
    getEl<HTMLInputElement>('p_ignoreRacialTraits').checked = s.ignoreRacialTraits;
    getEl<HTMLInputElement>('p_preFtlStart').checked = s.preFtlStart;
    getEl<HTMLSelectElement>('p_galaxySize').value = s.galaxySize;
    getEl<HTMLSelectElement>('p_galaxyShape').value = s.galaxyShape;

    const setSlider = (key: string, val: number, suffix = ''): void => {
      const inp = document.getElementById(`p_${key}`) as HTMLInputElement | null;
      const lbl = document.getElementById(`v_${key}`);
      if (inp) inp.value = String(val);
      if (lbl) lbl.textContent = `${val}${suffix}`;
    };
    setSlider('wormholePairs', s.wormholePairs);
    setSlider('crustRichness', s.crustRichness);
    setSlider('gateCost', s.gateCost);
    setSlider('colCostMult', s.colCostMult, '%');
    setSlider('interceptRad', s.interceptRad);
    setSlider('salvageRate', s.salvageRate, '%');
    setSlider('aggroBias', s.aggroBias, '%');
    setSlider('sprawlPenalty', s.sprawlPenalty, '%');

    // Debug & UI
    this.showEventLog = s.showEventLog;
    getEl<HTMLInputElement>('p_showEventLog').checked = s.showEventLog;
    getEl<HTMLInputElement>('p_debugPerf').checked = s.debugPerf;
    getEl<HTMLInputElement>('p_debugHistory').checked = s.debugHistory;
    getEl<HTMLInputElement>('p_debugTelemetry').checked = s.debugTelemetry;
    this.setActiveSpeedButton(s.speed);
  }

  public setSelection(sel: MapSelection): void {
    const sameDebris =
      sel?.kind === 'debris' &&
      this.selection?.kind === 'debris' &&
      sel.index === this.selection.index;
    const samePlanet =
      sel?.kind === 'planet' &&
      this.selection?.kind === 'planet' &&
      sel.index === this.selection.index;
    if (!sameDebris) {
      this.debrisWrecksExpanded = false;
    }
    if (!samePlanet) {
      this.planetFleetsExpanded = false;
    }
    if (!this.pendingInspectorDrilldown) {
      this.inspectorBackTarget = null;
    }
    this.pendingInspectorDrilldown = false;
    this.selection = sel;
    this.syncInspectorBackButton();
    this.syncReportRowHighlight();
    if (!sel) {
      getEl('planetInspector').style.display = 'none';
      getEl('planetInspector').classList.remove('system-drawer');
      getEl('inspSystemWrap').style.display = 'none';
      this.lastSystemStripKey = '';
      getEl('inspGlobeWrap').style.display = 'none';
      getEl('inspShipWrap').style.display = 'none';
      getEl('inspDebrisInboundWrap').style.display = 'none';
      getEl('inspDebrisHistoryWrap').style.display = 'none';
      getEl('inspPlanetFleetsWrap').style.display = 'none';
      this.inspShipRenderer.stop();
    } else if (this.lastHud) {
      void this.updateInspector(this.lastHud);
    }
  }

  public getSelection(): MapSelection {
    return this.selection;
  }

  public isFullModalOpen(): boolean {
    return this.activeModalSystem !== null || this.activeModalFleetId !== null;
  }

  public setStatus(text: string): void {
    getEl('statusMsg').textContent = text;
    getEl('statusMsgStats').textContent = text;
  }

  /** Remember a speed for the next ▶ without resuming (keeps the pause state). */
  public preselectSpeed(speed: number): void {
    if (speed <= 0) return;
    this.lastNonZeroSpeed = speed;
    this.setActiveSpeedButton(this.currentSpeed > 0 ? speed : 0);
  }

  public setActiveSpeedButton(speed: number): void {
    this.currentSpeed = speed;
    if (speed > 0) {
      this.lastNonZeroSpeed = speed;
    }
    const paused = speed === 0;
    const pauseBtn = getEl<HTMLButtonElement>('btnPause');
    pauseBtn.textContent = paused ? '▶' : '⏸';
    pauseBtn.title = paused ? `Resume (${this.lastNonZeroSpeed}x)` : 'Pause';
    pauseBtn.classList.toggle('active', paused);

    document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => {
      if (b.id === 'btnPause') return;
      b.classList.toggle('active', Number(b.dataset.speed) === this.lastNonZeroSpeed);
    });
    const chip = document.getElementById('btnSpeedMenu');
    if (chip) {
      chip.textContent = `${this.lastNonZeroSpeed}x ▾`;
      chip.classList.toggle('active', !paused);
    }
    this.syncEventLogVisibility();
  }

  private syncEventLogVisibility(): void {
    const visible = this.showEventLog && this.currentSpeed <= 1;
    getEl('eventLogWrap').style.display = visible ? 'flex' : 'none';
    getEl('eventLog').style.display = visible ? 'flex' : 'none';
  }

  public updateHistoryBar(
    enabled: boolean,
    index: number,
    total: number,
    year: number,
    isLive: boolean,
  ): void {
    const bar = getEl('historyBar');
    bar.classList.toggle('visible', enabled);
    if (!enabled) return;

    const maxIdx = Math.max(0, total - 1);
    const slider = getEl<HTMLInputElement>('historySlider');
    slider.max = String(maxIdx);
    slider.value = String(Math.min(index, maxIdx));

    const badge = getEl('historyBadge');
    badge.textContent = isLive ? 'DEBUG REC' : 'REPLAY';
    badge.classList.toggle('paused', !isLive);

    getEl('historyLabel').textContent = `Yr ${year.toFixed(1)} (${total > 0 ? index + 1 : 0}/${total})`;
    getEl('btnHistLive').classList.toggle('active', isLive);
  }

  public updatePerfHud(
    enabled: boolean,
    backend: 'WebGPU' | 'Canvas2D',
    fps: number,
    tps: number,
    wasmMs: number,
    uiMs: number,
    drawMs: number,
    systems: number,
    fleets: number,
    drawnVis: number,
    stepProfile?: HudSnapshot['stepProfile'],
    simBodies = 0,
  ): void {
    const hud = getEl('perfHud');
    hud.classList.toggle('visible', enabled);
    if (!enabled) return;

    const backendEl = getEl('perfBackend');
    backendEl.textContent = backend;
    backendEl.style.color = backend === 'WebGPU' ? 'var(--accent)' : 'var(--yellow)';

    const fpsEl = getEl('perfFps');
    fpsEl.textContent = String(Math.round(fps));
    fpsEl.style.color = fps >= 50 ? 'var(--green)' : fps >= 28 ? 'var(--yellow)' : 'var(--red)';

    getEl('perfTps').textContent = String(Math.round(tps));
    const wasmEl = getEl('perfWasm');
    wasmEl.textContent = `${wasmMs.toFixed(2)}ms`;
    if (stepProfile) {
      wasmEl.title = `Step phases (ms): econ ${stepProfile.econMs.toFixed(3)} | ai ${stepProfile.aiMs.toFixed(3)} | move ${stepProfile.moveMs.toFixed(3)} | ew ${stepProfile.ewScanMs.toFixed(3)} | combat ${stepProfile.combatMs.toFixed(3)} (total ${stepProfile.totalMs.toFixed(3)})`;
    }
    getEl('perfUi').textContent = `${uiMs.toFixed(2)}ms`;
    getEl('perfDraw').textContent = `${drawMs.toFixed(2)}ms`;
    getEl('perfSim').textContent =
      simBodies > 0 ? `${systems}s / ${simBodies}b / ${fleets}f` : `${systems}s / ${fleets}f`;
    getEl('perfVis').textContent = `${drawnVis}`;
  }

  public updateTelemetryInfo(count: number, lastYear: number | null): void {
    getEl('telemetryInfo').textContent =
      count > 0 && lastYear !== null
        ? `Recorded: ${count} years (last: ${lastYear})`
        : 'Recorded: 0 years';
  }

  public updateWinRateBar(res: TournamentResult, hud: HudSnapshot): void {
    getEl('tourneyLabel').textContent = `🏆 Win-Rate (${res.numGames} maps):`;
    const bar = getEl('winrateBar');
    bar.innerHTML = hud.empires
      .map((emp, idx) => {
        const w = res.winRates[idx] ?? 0;
        const label = w >= 9 ? `${emp.name.slice(0, 3)} ${w}%` : w >= 5 ? `${w}%` : '';
        return `<div class="wr-seg" style="width:${w}%;background:${emp.color};" title="${emp.name}: ${w}% (${res.wins[idx] ?? 0} wins)">${label}</div>`;
      })
      .join('');
  }

  public update(hud: HudSnapshot, forceDrawers = false): void {
    this.lastHud = hud;
    const now = performance.now();

    if (forceDrawers || now - this.lastHudUpdateMs >= 100) {
      this.lastHudUpdateMs = now;
      this.latestHud = hud;
      getEl('hudYear').textContent = hud.year.toFixed(1);
      this.updateEmpireHud(hud);
      this.renderDiplomacyMatrix(hud);
      this.renderEvents(hud);
      if (this.activeModalSystem !== null) {
        if (!this.modalRefreshInFlight && now - this.lastModalRefreshMs >= 900) {
          this.lastModalRefreshMs = now;
          void this.refreshActiveSystemModal();
        }
      } else if (this.selection !== null) {
        const minInterval = this.selection.kind === 'planet' ? 400 : 100;
        if (forceDrawers || now - this.lastInspectorRefreshMs >= minInterval) {
          this.lastInspectorRefreshMs = now;
          void this.updateInspector(hud);
        }
      }
      if (this.activeModalFleetId !== null) {
        void this.refreshFleetModal(hud, false);
      }
    }

    const fleetCountChanged = hud.fleetCount !== this.lastDrawerFleetCount;
    if (forceDrawers || fleetCountChanged || now - this.lastDrawerUpdateMs >= 150) {
      this.lastDrawerUpdateMs = now;
      this.lastDrawerFleetCount = hud.fleetCount;
      this.renderOpenDrawers(hud);
    }
  }

  public renderOpenDrawers(hud: HudSnapshot): void {
    this.lastHud = hud;
    if (getEl('drawerTech').classList.contains('open')) {
      if (this.activeTechTab === 'overview') this.renderTechOverview(hud);
      else this.renderTechBrowser(hud);
    }
    if (getEl('drawerStats').classList.contains('open')) {
      this.renderDNATable(hud);
      void this.renderPowerChart(hud);
    }
    if (getEl('drawerAstrography').classList.contains('open')) {
      const key = `${hud.planetCount}:${this.astrographyFilter}:${this.astrographySort}`;
      if (this.astrographyLastKey !== key) {
        void this.refreshAstrography();
      }
    }
    if (getEl('drawerReports').classList.contains('open') && !this.reportsInFlight) {
      this.reportsInFlight = true;
      void this.callbacks
        .getReportsSnapshot()
        .then((rep) => {
          this.lastReports = rep;
          const gateCount = rep.planets.reduce((acc, p) => acc + (p.hasGate ? 1 : 0), 0);
          const baseCount = rep.planets.reduce((acc, p) => acc + ((p.starbaseTier ?? 0) > 0 ? 1 : 0), 0);
          getEl('repBtnPlanets').textContent = `Planets (${rep.planets.length})`;
          getEl('repBtnFleets').textContent = `Fleets (${rep.fleets.length})`;
          getEl('repBtnStarbases').textContent = `🛡 Bases (${baseCount})`;
          getEl('repBtnStargates').textContent = `🌀 Gates (${gateCount})`;
          getEl('repBtnWormholes').textContent = `🟣 Wormholes (${hud.wormholes.length})`;
          getEl('repBtnDebris').textContent = `✦ Debris (${rep.debrisFields.length})`;

          this.renderActiveReportTab(hud, rep);
        })
        .finally(() => {
          this.reportsInFlight = false;
        });
    }
  }

  private loadCustomRaces(): RaceDef[] {
    try {
      const raw = localStorage.getItem(CUSTOM_RACES_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as RaceDef[]) : [];
    } catch {
      return [];
    }
  }

  private saveCustomRaces(): void {
    try {
      localStorage.setItem(CUSTOM_RACES_STORAGE_KEY, JSON.stringify(this.customRaces));
    } catch {
      // Ignore storage quota errors
    }
  }

  private allAvailableRaces(): RaceDef[] {
    return [...this.catalog.classicRaces, ...this.customRaces];
  }

  private formatLrtCodes(mask: number): string {
    if (mask === 0) return '—';
    return this.catalog.lrts
      .filter((l) => (mask & l.bit) !== 0)
      .map((l) => l.code)
      .join(',');
  }

  private initStaticControls(): void {
    // Populate Scenario select
    const scenSelect = getEl<HTMLSelectElement>('p_scenario');
    scenSelect.innerHTML = SCENARIOS.map(
      (s) => `<option value="${s.id}">${s.name}</option>`,
    ).join('');

    // Populate PRT select
    const prtSelect = getEl<HTMLSelectElement>('crPrt');
    prtSelect.innerHTML = this.catalog.prts
      .map((p) => `<option value="${p.code}">${p.shortName} – ${p.name}</option>`)
      .join('');
    this.updatePrtDescription();

    // Populate 14 LRT checkboxes
    const lrtGrid = getEl('crLrtGrid');
    lrtGrid.innerHTML = this.catalog.lrts
      .map(
        (l) => `<label class="lrt-check" title="${l.desc}">
          <input type="checkbox" data-lrt-bit="${l.bit}" />
          <span><b>${l.code}</b> – ${l.name}</span>
        </label>`,
      )
      .join('');

    // Populate Tech Browser categories
    const cats = Array.from(new Set(this.catalog.entries.map((e) => e.categoryLabel))).sort();
    const catSelect = getEl<HTMLSelectElement>('techCatFilter');
    catSelect.innerHTML =
      `<option value="all">All Categories (${this.catalog.entries.length})</option>` +
      cats.map((c) => `<option value="${c}">${c}</option>`).join('');
  }

  private updatePrtDescription(): void {
    const code = getEl<HTMLSelectElement>('crPrt').value;
    const found = this.catalog.prts.find((p) => p.code === code);
    getEl('crPrtDesc').textContent = found ? `${found.name}: ${found.desc}` : '';
  }

  private bindEvents(): void {
    // Speed buttons & Play/Pause toggle + single-tick step
    document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawSpeed = Number(btn.dataset.speed ?? 1);
        const speed =
          btn.id === 'btnPause'
            ? this.currentSpeed > 0
              ? 0
              : this.lastNonZeroSpeed > 0
                ? this.lastNonZeroSpeed
                : 1
            : rawSpeed;
        if (btn.id !== 'btnPause' && this.currentSpeed === 0) {
          // Paused: choosing a speed only preselects it (e.g. set 10x, start REC, then ▶).
          this.lastNonZeroSpeed = rawSpeed;
          this.setActiveSpeedButton(0);
          this.callbacks.onSpeedPreselect(rawSpeed);
          return;
        }
        this.setActiveSpeedButton(speed);
        this.callbacks.onSpeedChange(speed);
      });
    });

    // Speed presets live in a dropdown to save top-bar space.
    const speedMenu = getEl('speedMenu');
    getEl('btnSpeedMenu').addEventListener('click', (ev) => {
      ev.stopPropagation();
      speedMenu.classList.toggle('open');
    });
    speedMenu.addEventListener('click', () => speedMenu.classList.remove('open'));
    document.addEventListener('click', () => speedMenu.classList.remove('open'));

    getEl('btnStep').addEventListener('click', () => this.callbacks.onStepTick());

    // Interactive HUD empire lens multi-select & diplomacy relation hover
    const empiresBar = getEl('empiresBar');
    empiresBar.addEventListener('click', (e) => {
      const pill = (e.target as HTMLElement).closest<HTMLElement>('.emp-pill');
      if (!pill || pill.dataset.empIdx === undefined) return;
      const idx = Number(pill.dataset.empIdx);
      if (!Number.isNaN(idx)) {
        this.callbacks.onToggleEmpireLens(idx);
      }
    });
    empiresBar.addEventListener('mouseover', (e) => {
      const pill = (e.target as HTMLElement).closest<HTMLElement>('.emp-pill');
      if (!pill || pill.dataset.empIdx === undefined) return;
      const idx = Number(pill.dataset.empIdx);
      if (!Number.isNaN(idx) && this.hoveredEmpireIdx !== idx) {
        this.hoveredEmpireIdx = idx;
        this.updateHoveredEmpireRelations(this.latestHud);
      }
    });
    empiresBar.addEventListener('mouseleave', () => {
      if (this.hoveredEmpireIdx !== null) {
        this.hoveredEmpireIdx = null;
        this.updateHoveredEmpireRelations(this.latestHud);
      }
    });

    // Scanner field visual controls (Equilibrium Line, Range Contours, Contour Opacity)
    const syncContourOpacityUi = (pct: number): void => {
      const clamped = Math.max(0, Math.min(80, Math.round(pct)));
      getEl<HTMLInputElement>('p_contourOpacity').value = String(clamped);
      getEl('v_contourOpacity').textContent = `${clamped}%`;
    };

    document.querySelectorAll<HTMLButtonElement>('[data-eq-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.dataset.eqMode === 'none' ? 'none' : 'gap') as EquilibriumMode;
        document.querySelectorAll<HTMLButtonElement>('[data-eq-mode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.eqMode === mode);
        });
        this.callbacks.onEquilibriumModeChange(mode);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-contour-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.dataset.contourMode ?? 'subtle') as RangeContourMode;
        this.activeContourMode = mode;
        document.querySelectorAll<HTMLButtonElement>('[data-contour-mode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.contourMode === mode);
        });
        let pct = this.lastNonZeroContourOpacity;
        if (mode === 'hidden') pct = 0;
        else if (mode === 'subtle') pct = 22;
        else if (mode === 'full') pct = 58;
        else if (mode === 'outer') pct = pct > 0 ? pct : 45;
        if (pct > 0) this.lastNonZeroContourOpacity = pct;
        syncContourOpacityUi(pct);
        this.callbacks.onContourModeChange(mode);
        this.callbacks.onContourOpacityChange(pct / 100);
      });
    });

    getEl<HTMLInputElement>('p_contourOpacity').addEventListener('input', (e) => {
      const pct = Math.max(0, Math.min(80, Math.round(Number((e.target as HTMLInputElement).value))));
      getEl('v_contourOpacity').textContent = `${pct}%`;
      if (pct > 0) {
        this.lastNonZeroContourOpacity = pct;
        if (this.activeContourMode === 'hidden') {
          this.activeContourMode = 'subtle';
          document.querySelectorAll<HTMLButtonElement>('[data-contour-mode]').forEach((b) => {
            b.classList.toggle('active', b.dataset.contourMode === 'subtle');
          });
          this.callbacks.onContourModeChange('subtle');
        }
      }
      this.callbacks.onContourOpacityChange(pct / 100);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-diffraction-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.dataset.diffractionMode ?? 'off') as DiffractionMode;
        document.querySelectorAll<HTMLButtonElement>('[data-diffraction-mode]').forEach((b) => {
          b.classList.toggle('active', b.dataset.diffractionMode === mode);
        });
        this.callbacks.onDiffractionModeChange(mode);
      });
    });

    // Debug Performance HUD, Event Log, Telemetry & History Scrubber controls
    getEl<HTMLInputElement>('p_showEventLog').addEventListener('change', (e) => {
      this.showEventLog = (e.target as HTMLInputElement).checked;
      this.syncEventLogVisibility();
      if (this.showEventLog && this.currentSpeed <= 1 && this.lastHud) {
        this.renderEvents(this.lastHud);
      }
      this.callbacks.onShowEventLogToggle(this.showEventLog);
    });
    getEl('btnHideEventLog').addEventListener('click', () => {
      this.showEventLog = false;
      getEl<HTMLInputElement>('p_showEventLog').checked = false;
      this.syncEventLogVisibility();
      this.callbacks.onShowEventLogToggle(false);
    });
    getEl<HTMLInputElement>('p_debugPerf').addEventListener('change', (e) => {
      this.callbacks.onDebugPerfToggle((e.target as HTMLInputElement).checked);
    });
    getEl<HTMLInputElement>('p_debugHistory').addEventListener('change', (e) => {
      this.callbacks.onDebugHistoryToggle((e.target as HTMLInputElement).checked);
    });
    getEl<HTMLInputElement>('p_debugTelemetry').addEventListener('change', (e) => {
      this.callbacks.onDebugTelemetryToggle((e.target as HTMLInputElement).checked);
    });
    getEl('btnCopyTelemetry').addEventListener('click', () => this.callbacks.onCopyTelemetry());
    getEl('btnClearTelemetry').addEventListener('click', () => this.callbacks.onClearTelemetry());
    getEl<HTMLInputElement>('historySlider').addEventListener('input', (e) => {
      this.callbacks.onHistoryScrub(Number((e.target as HTMLInputElement).value));
    });
    getEl('btnHistPrev').addEventListener('click', () => this.callbacks.onHistoryStep(-1));
    getEl('btnHistNext').addEventListener('click', () => this.callbacks.onHistoryStep(1));
    getEl('btnHistLive').addEventListener('click', () => this.callbacks.onHistoryLive());

    // Drawers
    document.querySelectorAll<HTMLButtonElement>('[data-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.toggleDrawer(btn.dataset.drawer as (typeof DRAWER_IDS)[number]);
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-close-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.toggleDrawer(btn.dataset.closeDrawer as (typeof DRAWER_IDS)[number]);
      });
    });

    // Galactic Astrography filter chips & sort dropdown
    getEl('astroFilterBar').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-astro-filter]');
      if (!btn) return;
      const next = btn.dataset.astroFilter as AstrographyFilter;
      if (!next) return;
      this.setAstrographyFilter(next);
    });
    getEl<HTMLSelectElement>('astroSortSelect').addEventListener('change', (e) => {
      this.astrographySort = (e.target as HTMLSelectElement).value as AstrographySort;
      void this.refreshAstrography(true);
    });

    getEl('btnReset').addEventListener('click', () => this.callbacks.onReset());
    getEl('btnBackInspector').addEventListener('click', () => this.closeOrBackInspector());
    getEl('btnCloseInspector').addEventListener('click', () => this.closeOrBackInspector());
    getEl('btnToggleDebrisWrecks').addEventListener('click', () => {
      this.debrisWrecksExpanded = !this.debrisWrecksExpanded;
      const body = getEl('inspDebrisWrecksBody');
      body.style.display = this.debrisWrecksExpanded ? 'block' : 'none';
      const hint = getEl('btnToggleDebrisWrecks').querySelector('.insp-wreck-hint');
      if (hint) hint.textContent = this.debrisWrecksExpanded ? 'Hide' : 'Show';
      const lbl = getEl('inspWreckToggleLabel');
      if (lbl.textContent) {
        lbl.textContent = lbl.textContent.replace(/^[▸▾]/, this.debrisWrecksExpanded ? '▾' : '▸');
      }
    });

    getEl('btnTogglePlanetFleets').addEventListener('click', () => {
      this.planetFleetsExpanded = !this.planetFleetsExpanded;
      const body = getEl('inspPlanetFleetsBody');
      body.style.display = this.planetFleetsExpanded ? 'block' : 'none';
      const hint = getEl('btnTogglePlanetFleets').querySelector('.insp-wreck-hint');
      if (hint) hint.textContent = this.planetFleetsExpanded ? 'Hide' : 'Show';
      const lbl = getEl('inspOrbitToggleLabel');
      if (lbl.textContent) {
        lbl.textContent = lbl.textContent.replace(/^[▸▾]/, this.planetFleetsExpanded ? '▾' : '▸');
      }
    });

    const handleStationedFleetClick = (e: Event): void => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('tr[data-fleet-id]');
      if (!row || !row.dataset.fleetId) return;
      const id = Number(row.dataset.fleetId);
      if (!Number.isNaN(id)) {
        void this.openFleetView(id);
      }
    };
    getEl('inspPlanetFleetsTbody').addEventListener('click', handleStationedFleetClick);
    getEl('sysOrbitFleetsTbody').addEventListener('click', handleStationedFleetClick);
    getEl('inspDebrisInboundTbody').addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('tr[data-fleet-id]');
      if (!row || !row.dataset.fleetId) return;
      const id = Number(row.dataset.fleetId);
      const x = Number(row.dataset.x);
      const y = Number(row.dataset.y);
      if (Number.isNaN(id)) return;
      if (this.selection?.kind === 'debris') {
        const dIdx = this.selection.index;
        const pos = this.lastDebrisPos?.index === dIdx ? this.lastDebrisPos : null;
        this.inspectorBackTarget = {
          selection: { kind: 'debris', index: dIdx },
          x: pos ? pos.x : Number.NaN,
          y: pos ? pos.y : Number.NaN,
          label: `← D#${dIdx + 1}`,
        };
        this.pendingInspectorDrilldown = true;
      }
      this.callbacks.onSelectObject({ kind: 'fleet', id });
      if (!Number.isNaN(x) && !Number.isNaN(y)) {
        this.focusWorldPointOnMap(x, y, 55);
      }
    });

    // Procedural Planet Inspector -> System View modal events
    getEl('btnOpenSystemView').addEventListener('click', () => {
      if (this.selection?.kind === 'planet') {
        void this.openSystemView(this.selection.index);
      }
    });
    getEl('btnOpenSystemViewDrawer').addEventListener('click', () => {
      if (this.selection?.kind === 'planet') {
        void this.openSystemView(this.selection.index);
      }
    });
    getEl('btnOpenOrreryDrawer').addEventListener('click', () => {
      if (this.selection?.kind === 'planet') {
        void this.openSystemView(this.selection.index, undefined, undefined, 'orrery');
      }
    });
    getEl('btnCloseSystemModal').addEventListener('click', () => this.closeSystemView());
    getEl('systemModal').addEventListener('click', (e) => {
      if (e.target === getEl('systemModal')) {
        if (getEl('sysPreviewBox').classList.contains('expanded')) {
          this.setSysPreviewExpanded(false);
        } else {
          this.closeSystemView();
        }
      }
    });
    getEl('btnToggleSysExpand').addEventListener('click', () => {
      const isExp = getEl('sysPreviewBox').classList.contains('expanded');
      this.setSysPreviewExpanded(!isExp);
    });
    getEl('btnToggleSysSpin').addEventListener('click', () => {
      const next = !this.sysPreviewRenderer.isSpinPaused();
      this.sysPreviewRenderer.setSpinPaused(next);
      const btn = getEl('btnToggleSysSpin');
      btn.textContent = next ? '▶ Spin' : '⏸ Pause';
      btn.classList.toggle('active', next);
    });
    getEl('btnSysCleanShot').addEventListener('click', async () => {
      const blob = await this.sysPreviewRenderer.capturePngBlob();
      if (!blob) return;
      const meta = this.getSelectedWorldBookmarkMeta();
      const fname = meta
        ? `sistars-${meta.worldType}-${meta.seed}.png`
        : `sistars-object-${Date.now()}.png`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
    getEl('btnSysSaveWorld').addEventListener('click', () => {
      void this.saveCurrentWorldToGallery();
    });
    getEl('btnSysOpenGallery').addEventListener('click', () => {
      const box = getEl('sysWorldGallery');
      const show = box.style.display === 'none';
      box.style.display = show ? 'block' : 'none';
      if (show) this.renderSavedWorldsGallery();
    });
    getEl('btnCloseSysGallery').addEventListener('click', () => {
      getEl('sysWorldGallery').style.display = 'none';
    });
    this.updateSavedWorldsCount();
    void this.syncSavedWorldsFromServer();
    getEl('btnCloseSysExpand').addEventListener('click', () => this.setSysPreviewExpanded(false));
    getEl('sysPreviewCanvas').addEventListener('dblclick', () => {
      const isExp = getEl('sysPreviewBox').classList.contains('expanded');
      this.setSysPreviewExpanded(!isExp);
    });
    getEl('btnSysPrev').addEventListener('click', () => this.stepSystemView(-1));
    getEl('btnSysNext').addEventListener('click', () => this.stepSystemView(1));
    getEl<HTMLInputElement>('sysMassScaleSlider').addEventListener('change', (e) => {
      (e.currentTarget as HTMLInputElement).blur();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (getEl('fleetPreviewBox').classList.contains('expanded')) {
          this.setFleetPreviewExpanded(false);
        } else if (getEl('fleetModal').style.display !== 'none') {
          this.closeFleetView();
        } else if (getEl('sysPreviewBox').classList.contains('expanded')) {
          this.setSysPreviewExpanded(false);
        } else if (getEl('systemModal').style.display !== 'none') {
          this.closeSystemView();
        } else if (DRAWER_IDS.some((id) => getEl(id).classList.contains('open'))) {
          this.closeAllDrawers();
        } else if (this.selection !== null) {
          this.closeOrBackInspector();
        }
        return;
      }
      if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        getEl('systemModal').style.display !== 'none' &&
        this.activeModalSystem !== null
      ) {
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
          return;
        }
        e.preventDefault();
        this.stepSystemView(e.key === 'ArrowRight' ? 1 : -1);
      }
    });

    // Fleet Inspector -> Fleet 3D View modal events
    getEl('btnOpenFleetView').addEventListener('click', () => {
      if (this.selection?.kind === 'fleet') {
        void this.openFleetView(this.selection.id);
      }
    });
    getEl('btnCloseFleetModal').addEventListener('click', () => this.closeFleetView());
    getEl('fleetModal').addEventListener('click', (e) => {
      if (e.target === getEl('fleetModal')) {
        if (getEl('fleetPreviewBox').classList.contains('expanded')) {
          this.setFleetPreviewExpanded(false);
        } else {
          this.closeFleetView();
        }
      }
    });
    getEl('btnResetFleetCam').addEventListener('click', () => {
      this.modalShipRenderer.resetCamera();
    });
    getEl('btnToggleFleetExpand').addEventListener('click', () => {
      const isExp = getEl('fleetPreviewBox').classList.contains('expanded');
      this.setFleetPreviewExpanded(!isExp);
    });
    getEl('btnCloseFleetExpand').addEventListener('click', () => this.setFleetPreviewExpanded(false));
    getEl('fleetPreviewCanvas').addEventListener('dblclick', () => {
      const isExp = getEl('fleetPreviewBox').classList.contains('expanded');
      this.setFleetPreviewExpanded(!isExp);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-fleet-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode: ShipViewMode = btn.dataset.fleetMode === 'blueprint' ? 'blueprint' : 'solid';
        this.setFleetModalMode(mode);
      });
    });
    getEl('btnBackToParentPlanet').addEventListener('click', () => {
      if (this.activeModalSelection !== 'star' && this.activeModalSelection !== 'star2') {
        this.selectModalItem({ bodyIdx: this.activeModalSelection.bodyIdx, moonIdx: null });
      }
    });
    document.querySelectorAll<HTMLButtonElement>('[data-sys-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.sysTab === 'orrery' ? 'orrery' : 'bodies';
        this.setSystemModalTab(tab);
      });
    });
    getEl('btnOrreryOverview').addEventListener('click', () => {
      this.sysOrreryRenderer.focusOn('overview');
    });
    getEl('btnOrreryPrimary').addEventListener('click', () => {
      this.sysOrreryRenderer.focusPrimaryWorld();
    });
    getEl('btnOrreryPause').addEventListener('click', () => {
      const paused = this.sysOrreryRenderer.togglePaused();
      getEl('btnOrreryPause').textContent = paused ? '▶ Orbits' : '⏸ Orbits';
      getEl('btnOrreryPause').classList.toggle('active', paused);
    });
    const pathsSwitch = document.getElementById('orreryPathsSwitch');
    pathsSwitch?.querySelectorAll<HTMLButtonElement>('[data-orbit-paths]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn.dataset.orbitPaths as 'off' | 'major' | 'all') || 'major';
        this.sysOrreryRenderer.setOrbitPathsMode(mode);
        pathsSwitch
          .querySelectorAll<HTMLButtonElement>('[data-orbit-paths]')
          .forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    const massSlider = document.getElementById('sysMassScaleSlider') as HTMLInputElement | null;
    massSlider?.addEventListener('input', () => {
      const level = Math.max(1, Math.min(4, Number(massSlider.value) || 3));
      this.applySystemMassScale(level);
    });
    const inspMassSlider = document.getElementById('inspMassScaleSlider') as HTMLInputElement | null;
    inspMassSlider?.addEventListener('input', () => {
      const level = Math.max(1, Math.min(4, Number(inspMassSlider.value) || 3));
      this.applySystemMassScale(level);
    });
    getEl('btnOrreryInspect').addEventListener('click', () => {
      const target = this.sysOrreryRenderer.getFocusTarget();
      if (target === 'overview') return;
      this.setSystemModalTab('bodies');
      this.selectModalItem(target);
    });

    // Theme picker cards + top-bar quick-cycle button
    const themeOrder: UiTheme[] = ['tactical', 'atlas', 'glass'];
    document.querySelectorAll<HTMLButtonElement>('[data-ui-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = (btn.dataset.uiTheme as UiTheme) || 'tactical';
        this.applyTheme(next);
        this.callbacks.onThemeChange?.(next);
      });
    });
    document.getElementById('btnCycleTheme')?.addEventListener('click', () => {
      const idx = themeOrder.indexOf(this.activeTheme);
      const next = themeOrder[(idx + 1) % themeOrder.length];
      this.applyTheme(next);
      this.callbacks.onThemeChange?.(next);
    });

    // Tech drawer tabs
    document.querySelectorAll<HTMLButtonElement>('[data-tech-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTechTab = btn.dataset.techTab === 'browser' ? 'browser' : 'overview';
        getEl('techTabOverview').classList.toggle('active', this.activeTechTab === 'overview');
        getEl('techTabBrowser').classList.toggle('active', this.activeTechTab === 'browser');
        getEl('techOverviewPane').style.display = this.activeTechTab === 'overview' ? 'flex' : 'none';
        getEl('techBrowserPane').style.display = this.activeTechTab === 'browser' ? 'flex' : 'none';
        if (this.lastHud) this.renderOpenDrawers(this.lastHud);
      });
    });

    // Tech browser filters
    const reRenderBrowser = () => {
      if (this.lastHud) this.renderTechBrowser(this.lastHud);
    };
    getEl('techSearch').addEventListener('input', reRenderBrowser);
    getEl('techCatFilter').addEventListener('change', reRenderBrowser);
    getEl('techStatusFilter').addEventListener('change', reRenderBrowser);

    // Races drawer events
    getEl('crPrt').addEventListener('change', () => this.updatePrtDescription());
    getEl('btnSelectClassic6').addEventListener('click', () => {
      this.selectedRaceIds = new Set(this.catalog.classicRaces.map((r) => r.id));
      this.renderRaceRoster();
    });
    getEl('btnSelectAllRaces').addEventListener('click', () => {
      this.selectedRaceIds = new Set(this.allAvailableRaces().slice(0, 16).map((r) => r.id));
      this.renderRaceRoster();
    });
    getEl('btnLaunchRoster').addEventListener('click', () => {
      const chosen = this.allAvailableRaces().filter((r) => this.selectedRaceIds.has(r.id));
      if (chosen.length < 2 || chosen.length > 16) {
        getEl('crStatus').textContent = 'Select between 2 and 16 races to launch.';
        return;
      }
      getEl('crStatus').textContent = `Launched galaxy with ${chosen.length} empires!`;
      this.callbacks.onLaunchRaces(chosen);
    });

    getEl('btnCreateRace').addEventListener('click', () => {
      const name = getEl<HTMLInputElement>('crName').value.trim();
      if (!name) {
        getEl('crStatus').textContent = 'Please enter a race name.';
        return;
      }
      const color = getEl<HTMLInputElement>('crColor').value;
      const prt = getEl<HTMLSelectElement>('crPrt').value;
      const focus = getEl<HTMLSelectElement>('crFocus').value;
      let lrtMask = 0;
      document.querySelectorAll<HTMLInputElement>('input[data-lrt-bit]').forEach((cb) => {
        if (cb.checked) lrtMask |= Number(cb.dataset.lrtBit ?? 0);
      });
      const newRace: RaceDef = {
        id: `custom_${Date.now()}`,
        name,
        color,
        prt,
        lrtMask,
        isCustom: true,
        doctrine: doctrinePreset(focus),
      };
      this.customRaces.push(newRace);
      this.saveCustomRaces();
      if (this.selectedRaceIds.size < 16) {
        this.selectedRaceIds.add(newRace.id);
      }
      getEl<HTMLInputElement>('crName').value = '';
      getEl('crStatus').textContent = `✓ Created "${name}" (${shortPrt(prt)}). Click Launch Galaxy to play!`;
      this.renderRaceRoster();
    });

    getEl('raceRosterList').addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement;
      if (!target.dataset.raceId) return;
      const id = target.dataset.raceId;
      if (target.checked) {
        if (this.selectedRaceIds.size >= 16) {
          target.checked = false;
          getEl('crStatus').textContent = 'Maximum 16 empires per galaxy.';
          return;
        }
        this.selectedRaceIds.add(id);
      } else {
        this.selectedRaceIds.delete(id);
      }
      this.updateRosterCount();
    });

    getEl('raceRosterList').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-delete-race]');
      if (!btn || !btn.dataset.deleteRace) return;
      const id = btn.dataset.deleteRace;
      this.customRaces = this.customRaces.filter((r) => r.id !== id);
      this.selectedRaceIds.delete(id);
      this.saveCustomRaces();
      this.renderRaceRoster();
    });

    // Report tabs & sorting
    document.querySelectorAll<HTMLButtonElement>('[data-report]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const which = (btn.dataset.report ?? 'planets') as ReportTab;
        this.activeReportTab = which;
        getEl('repPlanetsWrap').style.display = which === 'planets' ? 'block' : 'none';
        getEl('repFleetsWrap').style.display = which === 'fleets' ? 'block' : 'none';
        getEl('repStarbasesWrap').style.display = which === 'starbases' ? 'block' : 'none';
        getEl('repStargatesWrap').style.display = which === 'stargates' ? 'block' : 'none';
        getEl('repWormholesWrap').style.display = which === 'wormholes' ? 'block' : 'none';
        getEl('repDebrisWrap').style.display = which === 'debris' ? 'block' : 'none';
        getEl('repBtnPlanets').classList.toggle('active', which === 'planets');
        getEl('repBtnFleets').classList.toggle('active', which === 'fleets');
        getEl('repBtnStarbases').classList.toggle('active', which === 'starbases');
        getEl('repBtnStargates').classList.toggle('active', which === 'stargates');
        getEl('repBtnWormholes').classList.toggle('active', which === 'wormholes');
        getEl('repBtnDebris').classList.toggle('active', which === 'debris');
        if (this.lastHud) this.renderOpenDrawers(this.lastHud);
      });
    });

    this.updateReportSortIndicators();
    document.querySelectorAll<HTMLTableCellElement>('table[data-sort-table] th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const table = th.closest('table[data-sort-table]') as HTMLTableElement | null;
        const tab = table?.dataset.sortTable as ReportTab | undefined;
        const key = th.dataset.sort;
        if (!tab || !key) return;

        const state = this.reportSort[tab] as { key: string; asc: boolean };
        if (state.key === key) {
          state.asc = !state.asc;
        } else {
          state.key = key;
          state.asc = ASC_DEFAULT_SORT_KEYS.has(key);
        }
        this.reportPage[tab] = 0;
        this.updateReportSortIndicators(tab);
        this.rerenderCurrentReportTab(true);
      });
    });

    const goReportPage = (nextPage: number): void => {
      const tab = this.activeReportTab;
      const maxPage = Math.max(0, Math.ceil(this.reportTotalRows / this.reportPageSize) - 1);
      const clamped = Math.max(0, Math.min(maxPage, nextPage));
      if (clamped === this.reportPage[tab]) return;
      this.reportPage[tab] = clamped;
      this.rerenderCurrentReportTab(true);
    };

    getEl('repPageFirst').addEventListener('click', () => goReportPage(0));
    getEl('repPagePrev').addEventListener('click', () => goReportPage(this.reportPage[this.activeReportTab] - 1));
    getEl('repPageNext').addEventListener('click', () => goReportPage(this.reportPage[this.activeReportTab] + 1));
    getEl('repPageLast').addEventListener('click', () => {
      const maxPage = Math.max(0, Math.ceil(this.reportTotalRows / this.reportPageSize) - 1);
      goReportPage(maxPage);
    });
    getEl<HTMLSelectElement>('repPageSize').addEventListener('change', (e) => {
      const val = Number((e.target as HTMLSelectElement).value);
      if (val > 0) {
        this.reportPageSize = val;
        this.reportPage[this.activeReportTab] = 0;
        this.rerenderCurrentReportTab(true);
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-fleet-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = (btn.dataset.fleetFilter ?? 'all') as 'all' | 'flight' | 'orbiting';
        this.fleetReportFilter = next;
        this.reportPage.fleets = 0;
        document.querySelectorAll<HTMLButtonElement>('[data-fleet-filter]').forEach((b) => {
          b.classList.toggle('active', b.dataset.fleetFilter === next);
        });
        this.rerenderCurrentReportTab(true);
      });
    });

    getEl('planetTableBody').addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest('tr');
      if (!row || !row.dataset.planetIdx) return;
      const idx = Number(row.dataset.planetIdx);
      const x = Number(row.dataset.x);
      const y = Number(row.dataset.y);
      if (Number.isNaN(idx)) return;
      this.callbacks.onSelectObject({ kind: 'planet', index: idx });
      if (!Number.isNaN(x) && !Number.isNaN(y)) {
        this.focusWorldPointOnMap(x, y, 55);
      }
      this.syncReportRowHighlight();
    });

    getEl('starbaseTableBody').addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest('tr');
      if (!row || !row.dataset.planetIdx) return;
      const idx = Number(row.dataset.planetIdx);
      const x = Number(row.dataset.x);
      const y = Number(row.dataset.y);
      if (Number.isNaN(idx)) return;
      this.callbacks.onSelectObject({ kind: 'planet', index: idx });
      if (!Number.isNaN(x) && !Number.isNaN(y)) {
        this.focusWorldPointOnMap(x, y, 55);
      }
      this.syncReportRowHighlight();
    });

    getEl('fleetTableBody').addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const row = target.closest('tr');
      if (!row || !row.dataset.fleetId) return;
      const id = Number(row.dataset.fleetId);
      if (Number.isNaN(id)) return;

      const isOrbiting = row.dataset.orbiting === '1';
      const targetIdx = Number(row.dataset.targetIdx);
      const routeCell = target.closest<HTMLElement>('[data-route-focus]');

      if (isOrbiting && !Number.isNaN(targetIdx)) {
        // Orbiting fleet: focus host system on map and open System View with this fleet highlighted
        this.callbacks.onSelectObject({ kind: 'planet', index: targetIdx });
        void this.callbacks.getPlanetDetail(targetIdx).then((pl) => {
          if (pl) this.focusWorldPointOnMap(pl.x, pl.y, 55);
        });
        if (!routeCell) {
          void this.openSystemView(targetIdx, id);
        }
        return;
      }

      if (routeCell) {
        const fromIdx = Number(row.dataset.fromIdx);
        this.callbacks.onSelectObject({ kind: 'fleet', id });
        void this.focusFleetRouteOnMap(
          id,
          Number.isNaN(fromIdx) ? null : fromIdx,
          Number.isNaN(targetIdx) ? null : targetIdx,
        );
        return;
      }

      this.callbacks.onSelectObject({ kind: 'fleet', id });
    });

    getEl('stargateTableBody').addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest('tr');
      if (!row || !row.dataset.planetIdx) return;
      const idx = Number(row.dataset.planetIdx);
      const x = Number(row.dataset.x);
      const y = Number(row.dataset.y);
      if (Number.isNaN(idx)) return;
      this.callbacks.onSelectObject({ kind: 'planet', index: idx });
      if (!Number.isNaN(x) && !Number.isNaN(y)) {
        this.focusWorldPointOnMap(x, y, 55);
      }
    });

    getEl('wormholeTableBody').addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const row = target.closest('tr');
      if (!row || !row.dataset.whIdx) return;
      const idx = Number(row.dataset.whIdx);
      if (Number.isNaN(idx) || !this.lastHud) return;
      const wh = this.lastHud.wormholes[idx];
      if (!wh) return;
      this.callbacks.onSelectObject({ kind: 'wormhole', index: idx });
      const ep = target.closest<HTMLElement>('[data-wh-end]')?.dataset.whEnd;
      if (ep === 'a') {
        this.focusWorldPointOnMap(wh.x1, wh.y1, 55);
      } else if (ep === 'b') {
        this.focusWorldPointOnMap(wh.x2, wh.y2, 55);
      } else {
        this.focusWorldBoxOnMap(
          Math.min(wh.x1, wh.x2),
          Math.min(wh.y1, wh.y2),
          Math.max(wh.x1, wh.x2),
          Math.max(wh.y1, wh.y2),
        );
      }
    });

    getEl('debrisTableBody').addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest('tr');
      if (!row || !row.dataset.debrisIdx) return;
      const idx = Number(row.dataset.debrisIdx);
      const x = Number(row.dataset.x);
      const y = Number(row.dataset.y);
      if (Number.isNaN(idx)) return;
      this.callbacks.onSelectObject({ kind: 'debris', index: idx });
      if (!Number.isNaN(x) && !Number.isNaN(y)) {
        this.focusWorldPointOnMap(x, y, 45);
      }
    });

    // Lab actions
    document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.callbacks.onLabAction(btn.dataset.action as LabAction);
      });
    });

    // Settings sliders, galaxy generator & sandbox checkbox
    const onGalaxySelect = () => {
      const size = getEl<HTMLSelectElement>('p_galaxySize').value;
      const shape = getEl<HTMLSelectElement>('p_galaxyShape').value;
      this.callbacks.onGalaxyChange(size, shape);
    };
    getEl('p_galaxySize').addEventListener('change', onGalaxySelect);
    getEl('p_galaxyShape').addEventListener('change', onGalaxySelect);

    getEl<HTMLSelectElement>('p_scenario').addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value as ScenarioId;
      this.callbacks.onScenarioChange(id);
    });

    getEl<HTMLInputElement>('p_ignoreRacialTraits').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.callbacks.onParamChange('ignoreRacialTraits', checked ? 1 : 0);
    });
    getEl<HTMLInputElement>('p_preFtlStart').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.callbacks.onParamChange('preFtlStart', checked ? 1 : 0);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-wh-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const val = Number(btn.dataset.whPreset ?? 2);
        if (Number.isNaN(val)) return;
        getEl<HTMLInputElement>('p_wormholePairs').value = String(val);
        getEl('v_wormholePairs').textContent = String(val);
        this.callbacks.onParamChange('wormholePairs', val);
      });
    });

    document.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param!;
        const num = parseFloat(input.value);
        const label = getEl(`v_${key}`);
        if (key === 'sprawlPenalty' || key === 'aggroBias' || key === 'salvageRate' || key === 'colCostMult') {
          label.textContent = `${num}%`;
        } else {
          label.textContent = String(num);
        }
        this.callbacks.onParamChange(key, num);
      });
    });
  }

  private renderRaceRoster(): void {
    const list = getEl('raceRosterList');
    const races = this.allAvailableRaces();
    list.innerHTML = races
      .map((r) => {
        const checked = this.selectedRaceIds.has(r.id) ? 'checked' : '';
        const lrtTxt = this.formatLrtCodes(r.lrtMask);
        const delBtn = r.isCustom
          ? `<button class="insp-close" data-delete-race="${r.id}" title="Delete custom race">✕</button>`
          : `<span style="font-size:0.6rem;color:var(--muted);">Classic</span>`;
        return `<div class="race-item" style="border-left-color:${r.color};">
          <label class="race-item-left">
            <input type="checkbox" data-race-id="${r.id}" ${checked} />
            <div>
              <div style="color:${r.color};font-weight:700;">${r.name}</div>
              <div class="race-meta">${shortPrt(r.prt)} | LRT: ${lrtTxt}</div>
            </div>
          </label>
          ${delBtn}
        </div>`;
      })
      .join('');
    this.updateRosterCount();
  }

  private updateRosterCount(): void {
    const count = this.selectedRaceIds.size;
    getEl('rosterCountInfo').textContent = `Selected: ${count} / 16 races (min 2)`;
  }

  private toggleDrawer(targetId: (typeof DRAWER_IDS)[number]): void {
    for (const id of DRAWER_IDS) {
      const el = getEl(id);
      if (id === targetId) el.classList.toggle('open');
      else el.classList.remove('open');
      const tabId = DRAWER_TAB_MAP[id];
      if (tabId) {
        getEl(tabId).classList.toggle('active', el.classList.contains('open'));
      }
    }
    if (targetId === 'drawerAstrography' && getEl('drawerAstrography').classList.contains('open')) {
      void this.refreshAstrography(true);
    }
    if (this.lastHud) this.renderOpenDrawers(this.lastHud);
  }

  private setAstrographyFilter(filter: AstrographyFilter): void {
    this.astrographyFilter = filter;
    getEl('astroFilterBar')
      .querySelectorAll<HTMLButtonElement>('[data-astro-filter]')
      .forEach((b) => b.classList.toggle('active', b.dataset.astroFilter === filter));
    void this.refreshAstrography(true);
  }

  private async refreshAstrography(force = false): Promise<void> {
    const key = `${this.lastHud?.planetCount ?? 0}:${this.astrographyFilter}:${this.astrographySort}`;
    if (!force && this.astrographyLastKey === key) return;
    const seq = ++this.astrographyReqSeq;
    const tbody = getEl('astroTableBody');
    if (tbody.children.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px;">Scanning galaxy star systems…</td></tr>`;
    }
    const cat = await this.callbacks.getAstrographyCatalog(
      this.astrographyFilter,
      this.astrographySort,
      150,
    );
    if (seq !== this.astrographyReqSeq) return;
    if (!cat) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px;">Astrography catalog is available in Local WASM mode.</td></tr>`;
      return;
    }
    this.astrographyLastKey = key;
    this.renderAstrographyCatalog(cat);
  }

  private renderAstrographyCatalog(cat: AstrographyCatalogView): void {
    const s = cat.stats;
    getEl('astroScannedBadge').textContent = `${s.totalSystems.toLocaleString()} systems • ${s.totalBodies.toLocaleString()} bodies`;

    // 1. Galaxy Census clickable summary tiles
    const censusItems: { label: string; value: string; filter: AstrographyFilter }[] = [
      { label: 'Black Holes', value: String(s.blackHoles), filter: 'blackhole' },
      { label: 'Pulsars', value: String(s.pulsars), filter: 'pulsar' },
      { label: 'White Dwarfs', value: String(s.whiteDwarfs), filter: 'whitedwarf' },
      { label: 'Binaries', value: String(s.binarySystems), filter: 'binary' },
      { label: 'Ringed Worlds', value: String(s.ringedPlanets), filter: 'rings' },
      { label: 'Comets', value: String(s.totalComets), filter: 'comets' },
      { label: 'Main Belts', value: String(s.asteroidBelts), filter: 'asteroidbelt' },
      { label: 'Kuiper Belts', value: String(s.kuiperBelts), filter: 'kuiperbelt' },
      { label: 'TNO Dwarfs', value: String(s.tnoCount), filter: 'tno' },
      { label: 'Habitable', value: String(s.habitableWorlds), filter: 'habitable' },
    ];
    const censusGrid = getEl('astroCensusGrid');
    censusGrid.innerHTML = censusItems
      .map(
        (item) => `<button type="button" class="astro-census-tile${this.astrographyFilter === item.filter ? ' active' : ''}" data-census-filter="${item.filter}">
          <span class="astro-census-val">${item.value}</span>
          <span class="astro-census-lbl">${item.label}</span>
        </button>`,
      )
      .join('');
    censusGrid.querySelectorAll<HTMLButtonElement>('[data-census-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.censusFilter as AstrographyFilter;
        this.setAstrographyFilter(this.astrographyFilter === f ? 'all' : f);
      });
    });

    // 2. Galactic Records clickable cards
    const r = cat.records;
    const recordCards: { title: string; rec: typeof r.mostMassiveStar }[] = [
      { title: 'Most Massive Star', rec: r.mostMassiveStar },
      { title: 'Largest Planet', rec: r.largestPlanet },
      { title: 'Heaviest Planet', rec: r.mostMassivePlanet },
      { title: 'Most Bodies', rec: r.mostBodiesSystem },
      { title: 'Comet Hub', rec: r.mostCometsSystem },
      { title: 'Richest Iron', rec: r.richestIron },
      { title: 'Richest Boranium', rec: r.richestBoranium },
      { title: 'Richest Germanium', rec: r.richestGermanium },
    ];
    const recGrid = getEl('astroRecordsGrid');
    recGrid.innerHTML = recordCards
      .filter((c) => c.rec !== null)
      .map(
        (c) => `<button type="button" class="astro-record-card" data-rec-sys="${c.rec!.systemIdx}">
          <span class="astro-rec-title">${c.title}</span>
          <span class="astro-rec-sys">${c.rec!.systemLabel}</span>
          <span class="astro-rec-detail">${c.rec!.detail}</span>
        </button>`,
      )
      .join('');
    recGrid.querySelectorAll<HTMLButtonElement>('[data-rec-sys]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sysIdx = Number(btn.dataset.recSys);
        if (!Number.isFinite(sysIdx)) return;
        this.callbacks.onSelectObject({ kind: 'planet', index: sysIdx });
        void this.openSystemView(sysIdx, undefined, undefined, 'orrery');
      });
    });

    // 3. Filtered & Sorted Systems Catalog Table
    getEl('astroMatchLabel').textContent =
      `Showing ${cat.rows.length} of ${cat.matchingCount.toLocaleString()} matching systems`;
    const tbody = getEl('astroTableBody');
    if (cat.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px;">No systems match this filter.</td></tr>`;
      return;
    }

    const drawer = getEl('drawerAstrography');
    const rightInset =
      drawer.classList.contains('open') && window.innerWidth > 768
        ? drawer.getBoundingClientRect().width
        : 0;

    tbody.innerHTML = cat.rows
      .map((row) => {
        const starBadge =
          row.starKind === 'BlackHole'
            ? '<span class="astro-badge exotic">BH</span>'
            : row.starKind === 'Pulsar'
              ? '<span class="astro-badge exotic">PSR</span>'
              : row.starKind === 'WhiteDwarf'
                ? '<span class="astro-badge">WD</span>'
                : row.starKind === 'BrownDwarf'
                  ? '<span class="astro-badge">BD</span>'
                  : '';
        const binTag = row.isBinary ? ` + ${row.companionClass}` : '';
        const feats: string[] = [];
        if (row.ringCount > 0) feats.push(`<span class="astro-badge ring">🪐 ${row.ringCount}</span>`);
        if (row.cometCount > 0) feats.push(`<span class="astro-badge comet">☄ ${row.cometCount}</span>`);
        if (row.hasAsteroidBelt) feats.push('<span class="astro-badge">Belt</span>');
        if (row.hasKuiperBelt) feats.push('<span class="astro-badge">Kuiper</span>');
        if (row.tnoCount > 0) feats.push(`<span class="astro-badge">TNO ${row.tnoCount}</span>`);
        if (row.minorAsteroidCount > 0) feats.push(`<span class="astro-badge">Rocks ${row.minorAsteroidCount}</span>`);
        const maxInfo =
          row.maxPlanetRadiusEarth > 0
            ? `${formatAstrophysicalRadius(row.maxPlanetRadiusEarth)} • ${formatAstrophysicalMass(row.maxPlanetMassEarth)}`
            : '—';
        const minStr = `<span class="c-iron">${Math.round(row.iron)}</span>/<span class="c-bora">${Math.round(row.boranium)}</span>/<span class="c-germ">${Math.round(row.germanium)}</span>`;
        return `<tr data-astro-sys="${row.systemIdx}" data-astro-x="${row.x}" data-astro-y="${row.y}" style="cursor:pointer;">
          <td><strong>#${row.systemIdx + 1}</strong></td>
          <td>${starBadge}${row.spectralClass}${binTag} <span style="color:var(--muted);font-size:0.62rem;">(${row.starMassSolar.toFixed(1)} Msol)</span></td>
          <td>${row.bodyCount} <span style="color:var(--muted);font-size:0.62rem;">(${row.moonCount}m)</span></td>
          <td>${feats.join('') || '<span style="color:var(--muted);">—</span>'}</td>
          <td>${maxInfo}</td>
          <td>${minStr}</td>
          <td><button type="button" class="hud-btn astro-action-btn" data-astro-open="${row.systemIdx}" title="Open 3D System View">3D</button></td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll<HTMLTableRowElement>('tr[data-astro-sys]').forEach((tr) => {
      const sysIdx = Number(tr.dataset.astroSys);
      const x = Number(tr.dataset.astroX);
      const y = Number(tr.dataset.astroY);
      tr.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('[data-astro-open]')) return;
        this.callbacks.onSelectObject({ kind: 'planet', index: sysIdx });
        this.callbacks.onFocusWorldRegion(x - 55, y - 55, x + 55, y + 55, rightInset);
      });
      tr.addEventListener('dblclick', () => {
        this.callbacks.onSelectObject({ kind: 'planet', index: sysIdx });
        void this.openSystemView(sysIdx, undefined, undefined, 'orrery');
      });
    });

    tbody.querySelectorAll<HTMLButtonElement>('[data-astro-open]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sysIdx = Number(btn.dataset.astroOpen);
        this.callbacks.onSelectObject({ kind: 'planet', index: sysIdx });
        void this.openSystemView(sysIdx, undefined, undefined, 'orrery');
      });
    });
  }

  public closeAllDrawers(): void {
    for (const id of DRAWER_IDS) {
      getEl(id).classList.remove('open');
      const tabId = DRAWER_TAB_MAP[id];
      if (tabId) {
        getEl(tabId).classList.remove('active');
      }
    }
  }

  private formatTechBadgesHtml(perkMask: number): string {
    return this.meta.breakthroughs
      .filter((bp) => (perkMask & bp.bit) !== 0)
      .map((bp) => {
        const code = bp.name
          .split(/\s+/)
          .map((w) => w[0] ?? '')
          .join('')
          .slice(0, 2)
          .toUpperCase();
        return `<span class="emp-perk-pip" title="${bp.name}: ${bp.desc}">${code}</span>`;
      })
      .join('');
  }

  public setEmpireLensState(activeEmpires: Set<number> | null): void {
    this.activeLensEmpires = activeEmpires ? new Set(activeEmpires) : null;
    this.applyEmpireLensClasses();
  }

  private applyEmpireLensClasses(): void {
    const bar = getEl('empiresBar');
    const pills = bar.querySelectorAll<HTMLElement>('.emp-pill');
    const hasFilter = this.activeLensEmpires !== null && this.activeLensEmpires.size > 0;
    pills.forEach((pill) => {
      const idx = Number(pill.dataset.empIdx ?? -1);
      const isSelected = hasFilter && this.activeLensEmpires!.has(idx);
      pill.classList.toggle('lens-active', isSelected);
      pill.classList.toggle('lens-dimmed', hasFilter && !isSelected);
    });
  }

  private updateEmpireHud(hud: HudSnapshot): void {
    const bar = getEl('empiresBar');
    const sig = hud.empires.map((e) => `${e.id}:${e.color}`).join('|');
    if (sig !== this.lastHudSignature) {
      this.lastHudSignature = sig;
      bar.innerHTML = hud.empires
        .map(
          (emp, idx) => `<div class="emp-pill" id="hudPill_${idx}" data-emp-idx="${idx}" style="--emp-color:${emp.color};">
            <div class="emp-row1">
              <span class="emp-name"><span class="emp-dot"></span>${emp.name}</span>
              <span class="emp-badges">
                <span class="emp-dip-badge" id="hudDip_${idx}"></span>
                <span class="emp-perks" id="hudTechB_${idx}"></span>
              </span>
            </div>
            <div class="emp-row2">
              <span id="hudStat_${idx}">1p · 25R</span>
              <span class="emp-metrics">
                <span class="emp-metric" title="Kills"><svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="M8 1v3M8 12v3M1 8h3M12 8h3"/></svg><span id="hudKill_${idx}">0</span></span>
                <span class="emp-metric" title="Stargates"><svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.2"/></svg><span id="hudGate_${idx}">0</span></span>
              </span>
            </div>
          </div>`,
        )
        .join('');
      this.applyEmpireLensClasses();
    }

    for (let i = 0; i < hud.empires.length; i++) {
      const emp = hud.empires[i];
      const pillEl = document.getElementById(`hudPill_${i}`);
      const statEl = document.getElementById(`hudStat_${i}`);
      const killEl = document.getElementById(`hudKill_${i}`);
      const gateEl = document.getElementById(`hudGate_${i}`);
      const badgeEl = document.getElementById(`hudTechB_${i}`);
      if (statEl) {
        const eraSuffix =
          emp.ftlUnlocked === false && emp.propulsionEra ? ` · ${emp.propulsionEra}` : '';
        statEl.textContent = `${formatCompact(emp.stats.planets)}p · ${formatCompact(emp.stats.res)}R${eraSuffix}`;
      }
      if (killEl) {
        killEl.textContent = formatCompact(emp.doctrine.kills);
      }
      if (gateEl) {
        gateEl.textContent = formatCompact(emp.stats.gates);
      }
      if (badgeEl) {
        const nextHtml = this.formatTechBadgesHtml(emp.perks);
        if (badgeEl.innerHTML !== nextHtml) badgeEl.innerHTML = nextHtml;
      }
      if (pillEl) {
        const isExtinct = emp.stats.planets === 0;
        pillEl.classList.toggle('extinct', isExtinct);
        const upkeep = emp.stats.fleetUpkeep ?? 0;
        const upkeepPct = emp.stats.res > 0 ? Math.round((upkeep / emp.stats.res) * 100) : 0;
        const fCount = emp.stats.fleetCount ?? 0;
        const orbCount = emp.stats.orbitingCount ?? 0;
        const ewTxt = `Cloak ${Math.round(emp.loadout.cloakArmedPct * 100)}% · Tachyon ${Math.round(emp.loadout.tachyonReductionPct * 100)}% · Jammer ${Math.round(emp.loadout.torpedoJammingPct * 100)}%`;
        const prefix = isExtinct ? '[EXTINCT] ' : '';
        pillEl.title = `${prefix}${emp.name}: ${emp.stats.planets.toLocaleString()} planets · ${Math.round(emp.stats.res).toLocaleString()} Res/yr · Upkeep ${upkeep.toFixed(1)} Res/yr (${upkeepPct}%) · Fleets ${fCount} (${orbCount} orbiting) · ${emp.doctrine.kills.toLocaleString()} kills · ${emp.stats.gates.toLocaleString()} stargates | EW: ${ewTxt}`;
      }
    }
    this.updateHoveredEmpireRelations(hud);
  }

  private latestHud: HudSnapshot | null = null;
  private dipMatrixAliveOnly = false;
  private lastDipMatrixSig = '';
  private hoveredEmpireIdx: number | null = null;

  private updateHoveredEmpireRelations(hud: HudSnapshot | null): void {
    const matrix = hud?.diplomacyMatrix;
    const count = hud?.empires.length ?? 0;
    for (let i = 0; i < count; i++) {
      const badge = document.getElementById(`hudDip_${i}`);
      if (!badge) continue;
      if (
        this.hoveredEmpireIdx === null ||
        !matrix ||
        this.hoveredEmpireIdx === i ||
        (hud && hud.empires[i].stats.planets === 0)
      ) {
        badge.className = 'emp-dip-badge';
        badge.textContent = '';
        continue;
      }
      const stance = matrix[this.hoveredEmpireIdx]?.[i] ?? 'Neutral';
      const cls = stance.toLowerCase();
      const short =
        stance === 'War'
          ? 'WAR'
          : stance === 'Ceasefire'
            ? 'CEASE'
            : stance === 'Alliance'
              ? 'ALLY'
              : 'NEUT';
      badge.className = `emp-dip-badge visible ${cls}`;
      badge.textContent = short;
    }
  }

  private renderDiplomacyMatrix(hud: HudSnapshot | null): void {
    const body = document.getElementById('diplomacyMatrixBody');
    if (!body || !hud) return;
    const matrix = hud.diplomacyMatrix;
    if (!matrix || matrix.length === 0) {
      body.innerHTML = '<div style="font-size:0.6rem;color:var(--muted);">No diplomacy data yet.</div>';
      return;
    }
    const indices = hud.empires
      .map((emp, idx) => ({ emp, idx, alive: emp.stats.planets > 0 }))
      .filter((item) => !this.dipMatrixAliveOnly || item.alive);
    const sig = `${this.dipMatrixAliveOnly}|${indices.map((x) => `${x.idx}:${x.alive ? 1 : 0}`).join(',')}|${matrix.map((r) => r.join(',')).join(';')}`;
    if (sig === this.lastDipMatrixSig) return;
    this.lastDipMatrixSig = sig;

    if (indices.length === 0) {
      body.innerHTML = '<div style="font-size:0.6rem;color:var(--muted);">No living empires.</div>';
      return;
    }

    const codeFor = (name: string): string => name.slice(0, 3).toUpperCase();
    const headerCols = indices
      .map(
        ({ emp, alive }) =>
          `<th class="${alive ? '' : 'extinct'}" style="color:${emp.color};" title="${emp.name}">${codeFor(emp.name)}</th>`,
      )
      .join('');

    const rowsHtml = indices
      .map(({ emp: rowEmp, idx: i, alive: rowAlive }) => {
        const cells = indices
          .map(({ emp: colEmp, idx: j, alive: colAlive }) => {
            const extinctCls = rowAlive && colAlive ? '' : 'extinct';
            if (i === j) {
              return `<td class="${extinctCls}" title="${rowEmp.name} (Self)"><span class="dip-self">·</span></td>`;
            }
            const stance = matrix[i]?.[j] ?? 'Neutral';
            const reverseStance = matrix[j]?.[i] ?? stance;
            const tip =
              stance === reverseStance
                ? `${rowEmp.name} ↔ ${colEmp.name}: ${stance}`
                : `${rowEmp.name} → ${colEmp.name}: ${stance}`;
            const cls = stance.toLowerCase();
            return `<td class="${extinctCls}" title="${tip}"><span class="dip-dot ${cls}"></span></td>`;
          })
          .join('');
        return `<tr><th class="${rowAlive ? '' : 'extinct'}" style="color:${rowEmp.color};" title="${rowEmp.name}">${codeFor(rowEmp.name)}</th>${cells}</tr>`;
      })
      .join('');

    body.innerHTML = `
      <table class="dip-matrix-table">
        <thead><tr><th></th>${headerCols}</tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="dip-legend">
        <span class="dip-legend-item"><span class="dip-dot war"></span>War</span>
        <span class="dip-legend-item"><span class="dip-dot ceasefire"></span>Ceasefire</span>
        <span class="dip-legend-item"><span class="dip-dot alliance"></span>Alliance</span>
        <span class="dip-legend-item"><span class="dip-dot neutral"></span>Neutral</span>
      </div>
    `;
  }

  private renderEvents(hud: HudSnapshot): void {
    if (!this.showEventLog || this.currentSpeed > 1) return;
    const sig = hud.events.map((ev) => `${ev.year.toFixed(0)}:${ev.text}`).join('|');
    if (sig === this.lastEventsSignature) return;
    this.lastEventsSignature = sig;
    const container = getEl('eventLog');
    getEl('btnHideEventLog').style.display = hud.events.length > 0 ? 'inline-flex' : 'none';
    container.innerHTML = hud.events
      .map(
        (ev) =>
          `<div class="log-item" style="border-right-color:${ev.color}"><b style="font-family:monospace;color:${ev.color}">[${ev.year.toFixed(0)}]</b> ${ev.text}</div>`,
      )
      .join('');
  }

  private setInspCell(idx: number, label: string, value: string, color = ''): void {
    getEl(`inspLbl${idx}`).textContent = label;
    const v = getEl(`inspVal${idx}`);
    v.textContent = value;
    v.style.color = color;
  }

  private stepSystemView(delta: number): void {
    if (!this.activeModalSystem) return;
    const total = this.lastHud?.planetCount ?? this.lastConfig.planets ?? 0;
    if (total <= 1) return;
    const nextId = (this.activeModalSystem.planetId + delta + total) % total;
    const currentTab: 'bodies' | 'orrery' = getEl('sysTabOrrery').classList.contains('active')
      ? 'orrery'
      : 'bodies';
    const keepItem =
      this.activeModalSelection === 'star' || this.activeModalSelection === 'star2'
        ? 'star'
        : undefined;
    void this.openSystemView(nextId, undefined, keepItem, currentTab);
  }

  private prepareOnHover(card: HTMLElement, body: SystemBodyView | MoonView, star: StarView): void {
    let timer: number | undefined;
    card.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      timer = window.setTimeout(() => {
        if (card.isConnected && card.matches(':hover') && !card.classList.contains('selected')) {
          this.sysPreviewRenderer.prepareWorldsmithBody(body, star);
        }
      }, 180);
    });
    card.addEventListener('pointerleave', () => window.clearTimeout(timer));
  }

  public async openSystemView(
    planetIdx: number,
    highlightFleetId?: number,
    initialItem?: 'star' | 'star2' | { bodyIdx: number; moonIdx: number | null },
    initialTab: 'bodies' | 'orrery' = 'bodies',
  ): Promise<void> {
    const seq = ++this.modalReqSeq;
    const [sys, pl, orbitFleets] = await Promise.all([
      this.callbacks.getStarSystem(planetIdx),
      this.callbacks.getPlanetDetail(planetIdx),
      this.callbacks.getPlanetFleets(planetIdx),
    ]);
    if (seq !== this.modalReqSeq || !sys) return;

    this.activeModalSystem = sys;
    setActiveWorldsmithSystem(sys.planetId);
    this.activeModalOrbitFleets = orbitFleets;
    this.activeModalStarbaseTier = pl?.starbaseTier ?? 0;
    this.activeModalSelection = { bodyIdx: sys.primaryIndex, moonIdx: null };
    getEl('systemModal').style.display = 'flex';
    const binaryTag = sys.companionStar ? ' • Binary' : '';
    getEl('sysModalTitle').textContent = `🌌 System #${sys.planetId} (${sys.bodies.length} bodies${binaryTag})`;
    const star2Meta = sys.companionStar ? ` + ${sys.companionStar.spectralClass}` : '';
    getEl('sysStarMeta').innerHTML =
      `${sys.star.spectralClass}${star2Meta} • ${Math.round(sys.star.tempK)} K • ${sys.star.massSolar.toFixed(2)} Msol • ${sys.star.luminositySolar.toFixed(2)} Lsol`;

    const sbWrap = getEl('sysStarbaseWrap');
    const sbTier = pl?.starbaseTier ?? 0;
    if (pl && sbTier > 0) {
      const dockMults = [0.75, 1.0, 1.25, 1.45, 1.65, 1.9];
      const repRates = [3, 10, 14, 18, 22, 28];
      const upkeeps = [0, 0.8, 1.5, 2.5, 4.0, 6.0];
      const hp = Math.round(pl.starbaseHp ?? 0);
      const maxHp = Math.max(1, Math.round(pl.starbaseMaxHp ?? 1));
      const pct = Math.round((hp / maxHp) * 100);
      sbWrap.style.display = 'flex';
      getEl('sysStarbaseTitle').textContent = `🛡 ${pl.starbaseName ?? 'Starbase'} (Tier ${sbTier})`;
      getEl('sysStarbaseHpBadge').textContent = `${hp} / ${maxHp} HP (${pct}%)`;
      getEl('sysStarbaseStats').innerHTML = `
        <div class="insp-stat"><span>Shipyard Dock</span><b style="color:var(--accent)">×${(dockMults[sbTier] ?? 1.0).toFixed(2)} build speed</b></div>
        <div class="insp-stat"><span>Fleet Repair</span><b style="color:#34d399">${repRates[sbTier] ?? 10}% HP/yr</b></div>
        <div class="insp-stat"><span>Orbital Firepower</span><b>${Math.round(hp * 0.22)} power</b></div>
        <div class="insp-stat"><span>Upkeep</span><b style="color:var(--muted)">${(upkeeps[sbTier] ?? 1.0).toFixed(1)} Res/yr</b></div>
      `;
    } else {
      sbWrap.style.display = 'none';
      getEl('sysStarbaseStats').innerHTML = '';
    }

    const fleetWrap = getEl('sysOrbitFleetsWrap');
    if (orbitFleets.length > 0) {
      fleetWrap.style.display = 'flex';
      getEl('sysOrbitFleetsTitle').textContent = `🛰 Stationed Fleets in Orbit (${orbitFleets.length})`;
      const classColors: Record<FleetClass, string> = {
        battleship: '#f87171',
        cruiser: '#93c5fd',
        bomber: '#34d399',
        freight: '#c084fc',
        col: '#fbbf24',
      };
      getEl('sysOrbitFleetsTbody').innerHTML = orbitFleets
        .map((fl) => {
          const hpPct = fl.maxPower > 0 ? Math.round((fl.power / fl.maxPower) * 100) : 100;
          const col = classColors[fl.type] ?? '#e2e8f0';
          const statTxt =
            fl.type === 'freight'
              ? `Cap ${Math.round(fl.maxPower)} kT`
              : `${Math.round(fl.power)} (${hpPct}%)`;
          const upkeepTxt = fl.upkeep !== undefined ? `${fl.upkeep.toFixed(1)} R/yr` : '—';
          const hl = highlightFleetId !== undefined && fl.id === highlightFleetId ? ' class="fleet-row-highlight"' : '';
          return `<tr data-fleet-id="${fl.id}"${hl} title="Open 3D Fleet View">
            <td>F#${fl.id}</td>
            <td style="color:${col};font-weight:bold;">${FLEET_LABELS[fl.type]}</td>
            <td>${statTxt}</td>
            <td style="color:var(--muted);">${upkeepTxt}</td>
          </tr>`;
        })
        .join('');
    } else {
      fleetWrap.style.display = 'none';
      getEl('sysOrbitFleetsTbody').innerHTML = '';
    }

    const strip = getEl('sysOrbitStrip');
    strip.innerHTML = '';

    // 1. Primary Star card
    const starLabel =
      sys.star.starKind === 'BlackHole'
        ? 'Black Hole'
        : sys.star.starKind === 'Pulsar'
          ? 'Pulsar'
          : sys.star.starKind === 'WhiteDwarf'
            ? `${sys.star.spectralClass} WD`
            : sys.star.starKind === 'BrownDwarf'
              ? `${sys.star.spectralClass} BD`
              : `${sys.star.spectralClass} Star`;
    const starCard = document.createElement('div');
    starCard.className = 'sys-body-card hab-star';
    starCard.dataset.sysItem = 'star';
    starCard.innerHTML = `
      <canvas class="sys-body-thumb" width="96" height="96"></canvas>
      <div class="sys-body-meta">
        <div class="sys-body-name">${starLabel}</div>
        <div class="sys-body-sub">${sys.star.starKind === 'BlackHole' ? `${sys.star.massSolar.toFixed(1)} Msol` : `${Math.round(sys.star.tempK)} K`}</div>
      </div>
    `;
    const starCanvas = starCard.querySelector<HTMLCanvasElement>('canvas');
    if (starCanvas) {
      renderProceduralThumbnailTo2d(starCanvas, { kind: 'star', star: sys.star });
    }
    starCard.addEventListener('click', () => this.selectModalItem('star'));
    strip.appendChild(starCard);

    // 1b. Optional Binary Companion Star card
    if (sys.companionStar) {
      const st2 = sys.companionStar;
      const st2Card = document.createElement('div');
      st2Card.className = 'sys-body-card hab-star';
      st2Card.dataset.sysItem = 'star2';
      st2Card.innerHTML = `
        <canvas class="sys-body-thumb" width="96" height="96"></canvas>
        <div class="sys-body-meta">
          <div class="sys-body-name">${st2.spectralClass} B</div>
          <div class="sys-body-sub">${Math.round(st2.tempK)} K</div>
        </div>
      `;
      const st2Canvas = st2Card.querySelector<HTMLCanvasElement>('canvas');
      if (st2Canvas) {
        renderProceduralThumbnailTo2d(st2Canvas, { kind: 'star', star: st2 });
      }
      st2Card.addEventListener('click', () => this.selectModalItem('star2'));
      strip.appendChild(st2Card);
    }

    // 2. Orbiting planets in ascending AU order
    const primaryHab = pl?.hab ?? 0.5;
    sys.bodies.forEach((body, idx) => {
      const isPrimary = idx === sys.primaryIndex;
      const habClass = this.getBodyHabClass(body, isPrimary, primaryHab);
      const card = document.createElement('div');
      card.className = `sys-body-card ${habClass}${isPrimary ? ' primary' : ''}`;
      card.dataset.sysItem = String(idx);
      card.dataset.detailTier = String(body.detailTier ?? 1);
      card.dataset.isPrimary = isPrimary ? '1' : '0';
      const ls = body.liveState;
      const bodyEmp = ls && ls.owner > 0 ? this.lastHud?.empires[ls.owner - 1] ?? null : null;
      const icons =
        (ls?.hasStargate ? '🌀' : '') +
        (ls?.hasJammer ? '📡' : '') +
        (ls?.hasStarbase ? '🛡' : '');
      const colonyBadge =
        ls && ls.owner > 0
          ? ` <span class="colony-badge" style="color:${bodyEmp?.color ?? ls.ownerColor};border-color:${bodyEmp?.color ?? ls.ownerColor}66;background:${bodyEmp?.color ?? ls.ownerColor}1f" title="Colonized by ${bodyEmp?.name ?? 'Empire'}">● ${Math.round(ls.popNorm * 100)}%</span>`
          : ls && (ls.inboundMissionOwner ?? 0) > 0
            ? ` <span class="colony-badge" style="color:${ls.ownerColor};border-color:${ls.ownerColor}66;background:${ls.ownerColor}18" title="Colonization expedition in transit (ETA ${(ls.inboundMissionEtaYr ?? 0).toFixed(1)} yr)">🚀 ${(ls.inboundMissionEtaYr ?? 0).toFixed(1)}y</span>`
            : '';
      const moonTag = body.moonsCount > 0 ? ` · ${body.moonsCount}m` : '';
      card.innerHTML = `
        <canvas class="sys-body-thumb" width="96" height="96"></canvas>
        <div class="sys-body-meta">
          <div class="sys-body-name" title="${body.name}">${isPrimary ? '★ ' : ''}${body.name.replace(/^System #\d+\s*/, '')}${colonyBadge}</div>
          <div class="sys-body-sub">${body.orbitAu.toFixed(2)} AU${moonTag} ${icons}</div>
        </div>
      `;
      const c = card.querySelector<HTMLCanvasElement>('canvas');
      if (c) {
        renderProceduralThumbnailTo2d(c, {
          kind: 'body',
          body,
          star: sys.star,
          companionStar: sys.companionStar,
        });
      }
      this.prepareOnHover(card, body, sys.star);
      card.addEventListener('click', () => this.selectModalItem({ bodyIdx: idx, moonIdx: null }));
      strip.appendChild(card);
    });

    this.setSystemModalTab(initialTab);
    this.applySystemMassScale(this.sysMassScale);
    this.selectModalItem(initialItem ?? { bodyIdx: sys.primaryIndex, moonIdx: null });
  }

  private applySystemMassScale(level: number): void {
    this.sysMassScale = Math.max(1, Math.min(4, Math.round(level)));
    const slider = document.getElementById('sysMassScaleSlider') as HTMLInputElement | null;
    if (slider) slider.value = String(this.sysMassScale);
    const inspSlider = document.getElementById('inspMassScaleSlider') as HTMLInputElement | null;
    if (inspSlider) inspSlider.value = String(this.sysMassScale);

    const labels: Record<number, string> = {
      1: 'Planets ≥0.05 ME',
      2: '+Dwarfs ≥0.03 ML',
      3: '+Minor ≥10 Pt',
      4: 'All Bodies',
    };
    const text = labels[this.sysMassScale] ?? 'All Bodies';
    const lblEl = document.getElementById('sysScaleLabel');
    if (lblEl) lblEl.textContent = text;
    const inspLblEl = document.getElementById('inspScaleLabel');
    if (inspLblEl) inspLblEl.textContent = text;

    const filterStrip = (stripId: string, cardSel: string, countId: string): void => {
      const strip = document.getElementById(stripId);
      let visibleCount = 0;
      let totalCount = 0;
      strip?.querySelectorAll<HTMLElement>(cardSel).forEach((card) => {
        const tierStr = card.dataset.detailTier;
        if (!tierStr) {
          visibleCount++;
          totalCount++;
          return;
        }
        totalCount++;
        const tier = Number(tierStr) || 1;
        const isPrimary = card.dataset.isPrimary === '1';
        const show = isPrimary || tier <= this.sysMassScale;
        card.style.display = show ? '' : 'none';
        if (show) visibleCount++;
      });
      const cntEl = document.getElementById(countId);
      if (cntEl) cntEl.textContent = `${visibleCount}/${totalCount}`;
    };

    filterStrip('sysOrbitStrip', '.sys-body-card', 'sysScaleCount');
    filterStrip('inspSystemStrip', '.insp-sys-card', 'inspScaleCount');

    this.sysOrreryRenderer.setDetailScale(this.sysMassScale);

    // Refresh active body's moon strip if viewing a planet (to filter captured irregular moons)
    if (this.activeModalSystem && typeof this.activeModalSelection === 'object') {
      const sel = this.activeModalSelection;
      const body = this.activeModalSystem.bodies[sel.bodyIdx];
      if (body && body.moons && body.moons.length > 0) {
        this.selectModalItem(sel);
      }
    }
  }

  private setSysPreviewExpanded(expanded: boolean): void {
    const box = getEl('sysPreviewBox');
    box.classList.toggle('expanded', expanded);
    const card = box.closest<HTMLElement>('.sys-modal-card');
    card?.classList.toggle('has-expanded-preview', expanded);
    getEl('btnToggleSysExpand').textContent = expanded ? '↙ Collapse' : '⛶ Expand';
  }

  private setSystemModalTab(tab: 'bodies' | 'orrery'): void {
    if (tab === 'orrery') {
      this.setSysPreviewExpanded(false);
    }
    getEl('sysTabBodies').classList.toggle('active', tab === 'bodies');
    getEl('sysTabOrrery').classList.toggle('active', tab === 'orrery');
    getEl('sysBodiesPane').style.display = tab === 'bodies' ? 'flex' : 'none';
    getEl('sysOrreryPane').style.display = tab === 'orrery' ? 'flex' : 'none';
    if (tab === 'orrery' && this.activeModalSystem) {
      this.sysPreviewRenderer.stop();
      const empireColors = (this.lastHud?.empires ?? []).map((e) => e.color);
      this.sysOrreryRenderer.setSystem(this.activeModalSystem, true, {
        fleets: this.activeModalOrbitFleets,
        empireColors,
        starbaseTier: this.activeModalStarbaseTier,
      });
      const paused = this.sysOrreryRenderer.isPaused();
      getEl('btnOrreryPause').textContent = paused ? '▶ Orbits' : '⏸ Orbits';
      getEl('btnOrreryPause').classList.toggle('active', paused);
    } else {
      this.sysOrreryRenderer.stop();
      if (this.activeModalSystem) {
        this.selectModalItem(this.activeModalSelection);
      }
    }
  }

  private getSelectedWorldBookmarkMeta(): {
    name: string;
    worldType: string;
    seed: number;
    rawSeed: number;
    starTempK: number;
    hasRings: boolean;
  } | null {
    const sys = this.activeModalSystem;
    const sel = this.activeModalSelection;
    if (!sys || !sel || sel === 'star' || sel === 'star2') return null;
    const body = sys.bodies[sel.bodyIdx];
    if (!body) return null;
    if (sel.moonIdx !== null) {
      const moon = body.moons?.[sel.moonIdx];
      if (!moon || !moon.worldType) return null;
      return {
        name: moon.name,
        worldType: moon.worldType,
        seed: Math.max(1, (moon.seed >>> 0) % 999_999),
        rawSeed: moon.seed,
        starTempK: Math.round(sys.star.tempK),
        hasRings: false,
      };
    }
    if (!body.worldType) return null;
    return {
      name: body.name,
      worldType: body.worldType,
      seed: Math.max(1, (body.seed >>> 0) % 999_999),
      rawSeed: body.seed,
      starTempK: Math.round(sys.star.tempK),
      hasRings: body.hasRings,
    };
  }

  private savedWorldsCache: Array<{
    id: string;
    name: string;
    worldType: string;
    seed: number;
    rawSeed: number;
    starTempK: number;
    hasRings: boolean;
    thumb: string;
  }> | null = null;

  private async syncSavedWorldsFromServer(): Promise<void> {
    try {
      const r = await fetch('/__dev/world-gallery', { cache: 'no-store' });
      if (!r.ok) return;
      const arr = await r.json();
      if (Array.isArray(arr)) {
        // Merge any local entries not yet on server, prefer server list
        const local = this.loadSavedWorlds();
        const byId = new Map<string, (typeof arr)[number]>();
        for (const item of arr) if (item?.id) byId.set(item.id, item);
        let mergedNew = false;
        for (const item of local) {
          if (item?.id && !byId.has(item.id)) {
            byId.set(item.id, item);
            mergedNew = true;
          }
        }
        const merged = [...byId.values()];
        this.savedWorldsCache = merged;
        try {
          localStorage.setItem('sistars_world_gallery_v1', JSON.stringify(merged));
        } catch {}
        this.updateSavedWorldsCount(merged.length);
        if (mergedNew) {
          void this.pushSavedWorldsToServer(merged);
        }
        if (getEl('sysWorldGallery').style.display !== 'none') {
          this.renderSavedWorldsGallery();
        }
      }
    } catch {}
  }

  private async pushSavedWorldsToServer(list: ReturnType<UiController['loadSavedWorlds']>): Promise<void> {
    try {
      await fetch('/__dev/world-gallery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(list),
      });
    } catch (err) {
      console.error('[WorldGallery] Failed saving to server:', err);
    }
  }

  private loadSavedWorlds(): Array<{
    id: string;
    name: string;
    worldType: string;
    seed: number;
    rawSeed: number;
    starTempK: number;
    hasRings: boolean;
    thumb: string;
  }> {
    if (this.savedWorldsCache) return this.savedWorldsCache;
    try {
      const raw = localStorage.getItem('sistars_world_gallery_v1');
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  private storeSavedWorlds(list: ReturnType<UiController['loadSavedWorlds']>): void {
    this.savedWorldsCache = list;
    try {
      localStorage.setItem('sistars_world_gallery_v1', JSON.stringify(list));
    } catch {}
    this.updateSavedWorldsCount(list.length);
    void this.pushSavedWorldsToServer(list);
  }

  private updateSavedWorldsCount(count?: number): void {
    const n = count ?? this.loadSavedWorlds().length;
    const btn = document.getElementById('btnSysOpenGallery');
    if (btn) btn.textContent = `★ Gallery (${n})`;
  }

  private async saveCurrentWorldToGallery(): Promise<void> {
    const meta = this.getSelectedWorldBookmarkMeta();
    if (!meta) return;
    let thumb = `/vendor/worldsmith/atlas/thumb/${meta.worldType}.webp`;
    try {
      const blob = await this.sysPreviewRenderer.capturePngBlob();
      if (blob) {
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 160;
        const ctx = c.getContext('2d');
        if (ctx) {
          const s = Math.min(bmp.width, bmp.height);
          ctx.drawImage(bmp, (bmp.width - s) * 0.5, (bmp.height - s) * 0.5, s, s, 0, 0, 160, 160);
          thumb = c.toDataURL('image/webp', 0.8);
        }
        bmp.close();
      }
    } catch {}

    const id = `${meta.worldType}:${meta.seed}`;
    const list = this.loadSavedWorlds().filter((w) => w.id !== id);
    list.unshift({ id, ...meta, thumb });
    if (list.length > 40) list.length = 40;
    this.storeSavedWorlds(list);

    const btn = getEl('btnSysSaveWorld');
    btn.textContent = '★ Saved!';
    window.setTimeout(() => {
      btn.textContent = '★ Save';
    }, 1100);
    if (getEl('sysWorldGallery').style.display !== 'none') {
      this.renderSavedWorldsGallery();
    }
  }

  private renderSavedWorldsGallery(): void {
    const grid = getEl('sysWorldGalleryGrid');
    const list = this.loadSavedWorlds();
    if (!list.length) {
      grid.innerHTML = `<div style="grid-column:1/-1;color:var(--muted);font-size:0.75rem;padding:24px;text-align:center;">No saved worlds yet. Click <b>★ Save</b> on any planet or moon you like!</div>`;
      return;
    }
    grid.innerHTML = list
      .map(
        (w, i) => `
      <div style="background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.22);border-radius:8px;padding:7px;display:flex;flex-direction:column;gap:5px;">
        <img src="${w.thumb}" alt="${w.worldType}" style="width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:6px;background:#000;cursor:pointer;" data-gal-open="${i}" />
        <div style="font-size:0.7rem;font-weight:600;color:#e2e8f0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${w.name}">${w.name}</div>
        <div style="font-size:0.62rem;font-family:monospace;color:var(--muted);">${formatWorldTypeTitle(w.worldType, 'Terrestrial')} #${w.seed}</div>
        <div style="display:flex;gap:4px;margin-top:auto;">
          <a href="https://ovidiuvio.github.io/worldsmith/?type=${encodeURIComponent(w.worldType)}&seed=${w.seed}" target="_blank" rel="noopener" class="hud-btn" style="flex:1;text-align:center;text-decoration:none;padding:2px 4px;font-size:0.6rem;">↗ WS</a>
          <button class="hud-btn" data-gal-del="${w.id}" style="padding:2px 6px;font-size:0.6rem;color:#fca5a5;" title="Remove">✕</button>
        </div>
      </div>`,
      )
      .join('');

    grid.querySelectorAll<HTMLElement>('[data-gal-open]').forEach((img) => {
      img.addEventListener('click', () => {
        const idx = Number(img.dataset.galOpen);
        const w = list[idx];
        const sys = this.activeModalSystem;
        if (!w || !sys) return;
        getEl('sysWorldGallery').style.display = 'none';
        getEl('sysSelectedLabel').textContent = `${w.name} (${formatWorldTypeTitle(w.worldType, 'Terrestrial')} #${w.seed})`;
        this.sysPreviewRenderer.setTarget(
          {
            kind: 'body',
            body: {
              name: w.name,
              orbitAu: 1,
              orbitAngleRad: 0,
              inclinationRad: 0,
              eccentricity: 0,
              radiusEarth: 1,
              massEarth: 1,
              detailTier: 1,
              mineralRichness: [0.5, 0.5, 0.5],
              bodyType: 'Terrestrial',
              worldType: w.worldType,
              tempK: 288,
              waterPct: 0.5,
              icePct: 0.1,
              atmoDensity: 0.7,
              atmoColorRgb: [0.4, 0.7, 1.0],
              cloudPct: 0.4,
              hasRings: w.hasRings,
              ringInner: 1.35,
              ringOuter: 2.2,
              ringColorRgb: [0.85, 0.8, 0.72],
              moonsCount: 0,
              moons: [],
              seed: w.rawSeed,
              liveState: null,
            },
            star: { ...sys.star, tempK: w.starTempK },
          },
          true,
        );
      });
    });

    grid.querySelectorAll<HTMLElement>('[data-gal-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delId = btn.dataset.galDel;
        this.storeSavedWorlds(this.loadSavedWorlds().filter((w) => w.id !== delId));
        this.renderSavedWorldsGallery();
      });
    });
  }

  public closeSystemView(): void {
    this.setSysPreviewExpanded(false);
    getEl('systemModal').style.display = 'none';
    this.sysPreviewRenderer.stop();
    this.sysOrreryRenderer.stop();
    this.activeModalSystem = null;
  }

  public async openOrreryForSystem(planetIdx: number, focusPrimary = false): Promise<void> {
    await this.openSystemView(planetIdx);
    if (!this.activeModalSystem) return;
    this.setSystemModalTab('orrery');
    if (focusPrimary) {
      this.sysOrreryRenderer.focusPrimaryWorld();
    }
  }

  public captureOrreryPng(): Promise<Blob | null> {
    return this.sysOrreryRenderer.capturePngBlob();
  }

  public async openPlanetGlobeForSystem(planetIdx: number): Promise<void> {
    await this.openSystemView(planetIdx);
    if (!this.activeModalSystem) return;
    this.setSystemModalTab('bodies');
    this.selectModalItem({ bodyIdx: this.activeModalSystem.primaryIndex, moonIdx: null });
  }

  public capturePlanetGlobePng(): Promise<Blob | null> {
    return this.sysPreviewRenderer.capturePngBlob();
  }

  public openDrawerById(drawerId: string): void {
    this.closeAllDrawers();
    const tabBtn = document.querySelector<HTMLButtonElement>(`[data-drawer="${drawerId}"]`);
    if (tabBtn) {
      tabBtn.click();
      return;
    }
    const drawer = document.getElementById(drawerId);
    if (drawer) drawer.classList.add('open');
  }

  public async openFleetForShot(fleetId: number, mode: 'solid' | 'blueprint'): Promise<void> {
    await this.openFleetView(fleetId);
    const btn = document.getElementById(mode === 'blueprint' ? 'fleetModeBlueprint' : 'fleetModeSolid');
    btn?.click();
  }

  public captureFleetCanvasPng(): Promise<Blob | null> {
    return this.modalShipRenderer.capturePngBlob();
  }

  private async stampLabelOnPngBlob(
    blob: Blob | null,
    label: string,
    frameBox?: HTMLElement | null,
  ): Promise<Blob | null> {
    if (!blob) return blob;
    try {
      const bmp = await createImageBitmap(blob);
      const pad = 12;
      const out = document.createElement('canvas');
      out.width = bmp.width + pad * 2;
      out.height = bmp.height + pad * 2;
      const ctx = out.getContext('2d');
      if (!ctx) {
        bmp.close();
        return blob;
      }
      // Clean dark outer margin matching cropped panel screenshots
      ctx.fillStyle = '#060910';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(bmp, pad, pad);
      bmp.close();

      // Subtle 1px theme-matched border around the inner view (no colored top bar)
      const borderCol = frameBox ? getComputedStyle(frameBox).borderColor : 'rgba(148, 163, 184, 0.28)';
      ctx.strokeStyle = borderCol && borderCol !== 'rgba(0, 0, 0, 0)' ? borderCol : 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(pad + 0.5, pad + 0.5, out.width - pad * 2 - 1, out.height - pad * 2 - 1);

      if (label.trim()) {
        const fontSize = Math.max(14, Math.round((out.height - pad * 2) * 0.022));
        ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
        ctx.shadowBlur = 5;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 1;
        ctx.fillStyle = 'rgba(241, 245, 249, 0.94)';
        ctx.fillText(label.trim(), pad + Math.round(fontSize * 0.95), pad + Math.round(fontSize * 0.85));
      }
      return await new Promise<Blob | null>((resolve) => out.toBlob((b) => resolve(b), 'image/png'));
    } catch {
      return blob;
    }
  }

  public async captureActiveModalPng(): Promise<{ blob: Blob | null; kind: 'orrery' | 'planet' | 'fleet' } | null> {
    const fleetModal = getEl('fleetModal');
    if (fleetModal.style.display !== 'none') {
      const raw = await this.modalShipRenderer.capturePngBlob();
      const label = getEl('fleetExpandedLabel').textContent ?? '';
      return { blob: await this.stampLabelOnPngBlob(raw, label, getEl('fleetPreviewBox')), kind: 'fleet' };
    }
    const sysModal = getEl('systemModal');
    if (sysModal.style.display !== 'none') {
      const orreryPane = getEl('sysOrreryPane');
      if (orreryPane.style.display !== 'none') {
        return { blob: await this.sysOrreryRenderer.capturePngBlob(), kind: 'orrery' };
      }
      const raw = await this.sysPreviewRenderer.capturePngBlob();
      const label = getEl('sysSelectedLabel').textContent ?? '';
      return { blob: await this.stampLabelOnPngBlob(raw, label, getEl('sysPreviewBox')), kind: 'planet' };
    }
    return null;
  }

  private async refreshActiveSystemModal(): Promise<void> {
    const curSys = this.activeModalSystem;
    if (!curSys) return;
    const planetIdx = curSys.planetId - 1;
    this.modalRefreshInFlight = true;
    try {
      const sys = await this.callbacks.getStarSystem(planetIdx);
      if (!sys || !this.activeModalSystem || this.activeModalSystem.planetId !== curSys.planetId) {
        return;
      }
      this.activeModalSystem = sys;
    setActiveWorldsmithSystem(sys.planetId);
      // Update colony badges in-place on sysOrbitStrip without rebuilding thumbnails
      const strip = getEl('sysOrbitStrip');
      sys.bodies.forEach((body, idx) => {
        const card = strip.querySelector<HTMLElement>(`.sys-body-card[data-sys-item="${idx}"]`);
        if (!card) return;
        const ls = body.liveState;
        const subEl = card.querySelector<HTMLElement>('.sys-body-sub');
        if (subEl) {
          const icons =
            (ls?.hasStargate ? '🌀' : '') +
            (ls?.hasJammer ? '📡' : '') +
            (ls?.hasStarbase ? '🛡' : '');
          const moonTag = body.moonsCount > 0 ? ` · ${body.moonsCount}m` : '';
          const subTxt = `${body.orbitAu.toFixed(2)} AU${moonTag}${icons ? ` ${icons}` : ''}`;
          if (subEl.textContent !== subTxt) subEl.textContent = subTxt;
        }
        const nameEl = card.querySelector<HTMLElement>('.sys-body-name');
        if (!nameEl) return;
        let badge = nameEl.querySelector<HTMLElement>('.colony-badge');
        if (ls && ls.owner > 0) {
          const bodyEmp = this.lastHud?.empires[ls.owner - 1] ?? null;
          const col = bodyEmp?.color ?? ls.ownerColor;
          const txt = `● ${Math.round(ls.popNorm * 100)}%`;
          if (badge) {
            if (badge.textContent !== txt) badge.textContent = txt;
          } else {
            badge = document.createElement('span');
            badge.className = 'colony-badge';
            badge.style.color = col;
            badge.style.borderColor = `${col}66`;
            badge.style.background = `${col}1f`;
            badge.title = `Colonized by ${bodyEmp?.name ?? 'Empire'}`;
            badge.textContent = txt;
            nameEl.appendChild(document.createTextNode(' '));
            nameEl.appendChild(badge);
          }
        } else if (ls && (ls.inboundMissionOwner ?? 0) > 0) {
          const col = ls.ownerColor;
          const eta = (ls.inboundMissionEtaYr ?? 0).toFixed(1);
          const txt = `🚀 ${eta}y`;
          if (badge) {
            if (badge.textContent !== txt) badge.textContent = txt;
          } else {
            badge = document.createElement('span');
            badge.className = 'colony-badge';
            badge.style.color = col;
            badge.style.borderColor = `${col}66`;
            badge.style.background = `${col}18`;
            badge.title = `Colonization expedition in transit (ETA ${eta} yr)`;
            badge.textContent = txt;
            nameEl.appendChild(document.createTextNode(' '));
            nameEl.appendChild(badge);
          }
        } else if (badge) {
          badge.remove();
        }
      });
      // Refresh stats & terraforming progress bars in-place (without touching 3D preview camera/mesh)
      if (typeof this.activeModalSelection === 'object' && this.activeModalSelection.moonIdx === null) {
        this.renderBodyStatsOnly(sys, this.activeModalSelection.bodyIdx);
      }
    } finally {
      this.modalRefreshInFlight = false;
    }
  }

  private renderBodyStatsOnly(sys: StarSystemView, bodyIdx: number): void {
    const body = sys.bodies[bodyIdx];
    if (!body) return;
    const statsEl = getEl('sysBodyStats');
    const ls = body.liveState;
    if (
      body.bodyType === 'AsteroidBelt' ||
      body.bodyType === 'KuiperBelt' ||
      body.bodyType === 'Comet' ||
      body.bodyType === 'MinorAsteroid'
    ) {
      return;
    }
    this.renderRegularBodyStatsHtml(statsEl, body, ls);
  }

  private renderRegularBodyStatsHtml(
    statsEl: HTMLElement,
    body: StarSystemView['bodies'][number],
    ls: StarSystemView['bodies'][number]['liveState'],
  ): void {
    const incDeg = Math.abs((body.inclinationRad ?? 0) * (180 / Math.PI)).toFixed(1);
    const minArr = body.mineralRichness ?? [50, 50, 50];
    const minStr = `Fe ${Math.round(minArr[0])}% · Bo ${Math.round(minArr[1])}% · Ge ${Math.round(minArr[2])}%`;

    const tierForCloseness = (c: number): 'terra-good' | 'terra-mid' | 'terra-poor' =>
      c >= 0.72 ? 'terra-good' : c >= 0.38 ? 'terra-mid' : 'terra-poor';

    const renderTerraBar = (
      nativeVal: number,
      curVal: number,
      maxVal: number,
      idealVal: number,
      tier: 'terra-good' | 'terra-mid' | 'terra-poor',
      fmt: (v: number) => string,
    ): string => {
      const span = maxVal - nativeVal;
      if (Math.abs(span) < 1e-3) return '';
      const pct = Math.max(0, Math.min(100, ((curVal - nativeVal) / span) * 100));
      return `
        <div class="terra-bar-wrap ${tier}" title="Species optimum: ${fmt(idealVal)} | Native ${fmt(nativeVal)} → Current ${fmt(curVal)} → Max ${fmt(maxVal)}">
          <div class="terra-bar-track">
            <div class="terra-bar-fill" style="width:${pct.toFixed(1)}%"></div>
            <div class="terra-bar-knob" style="left:${pct.toFixed(1)}%"></div>
          </div>
          <div class="terra-bar-ends">
            <span>${fmt(nativeVal)}</span>
            <span>${fmt(maxVal)}</span>
          </div>
        </div>
      `;
    };

    const hasTerra = !!(ls && ls.terraPct > 0.5);
    const MAX_BLEND = 0.85;
    const idealTemp = ls?.idealTempK && ls.idealTempK > 0 ? ls.idealTempK : 288;
    const idealWater = ls?.idealWaterPct !== undefined && ls.idealWaterPct > 0 ? ls.idealWaterPct : 0.55;
    const idealAtmo = ls?.idealAtmoDensity !== undefined && ls.idealAtmoDensity > 0 ? ls.idealAtmoDensity : 0.72;
    const idealRad = ls?.idealRadMr && ls.idealRadMr > 0 ? ls.idealRadMr : 28;

    const tempTier = tierForCloseness(1 - Math.abs(body.tempK - idealTemp) / 140);
    const tempDeltaK =
      hasTerra && ls?.nativeTempK && ls.nativeTempK > 0
        ? Math.round(body.tempK - ls.nativeTempK)
        : 0;
    const tempDeltaHtml =
      Math.abs(tempDeltaK) >= 2
        ? ` <span class="terra-delta ${tempTier}">(${tempDeltaK > 0 ? '+' : ''}${tempDeltaK} K)</span>`
        : '';
    const tempBarHtml =
      hasTerra && ls?.nativeTempK && ls.nativeTempK > 0 && Math.abs(idealTemp - ls.nativeTempK) >= 8
        ? renderTerraBar(
            ls.nativeTempK,
            body.tempK,
            ls.nativeTempK + (idealTemp - ls.nativeTempK) * MAX_BLEND,
            idealTemp,
            tempTier,
            (v) => `${Math.round(v)} K`,
          )
        : '';

    const waterTier = tierForCloseness(1 - Math.abs(body.waterPct - idealWater) / 0.55);
    const waterDeltaPct =
      hasTerra && ls?.nativeWaterPct !== undefined
        ? Math.round((body.waterPct - ls.nativeWaterPct) * 100)
        : 0;
    const waterDeltaHtml =
      Math.abs(waterDeltaPct) >= 2
        ? ` <span class="terra-delta ${waterTier}">(${waterDeltaPct > 0 ? '+' : ''}${waterDeltaPct}%)</span>`
        : '';
    const waterMax =
      ls?.nativeWaterPct !== undefined
        ? Math.max(0, Math.min(0.92, ls.nativeWaterPct + (idealWater - ls.nativeWaterPct) * MAX_BLEND * 0.85))
        : body.waterPct;
    const waterBarHtml =
      hasTerra && ls?.nativeWaterPct !== undefined && Math.abs(waterMax - ls.nativeWaterPct) >= 0.03
        ? renderTerraBar(
            ls.nativeWaterPct * 100,
            body.waterPct * 100,
            waterMax * 100,
            idealWater * 100,
            waterTier,
            (v) => `${Math.round(v)}%`,
          )
        : '';

    const atmoTier = tierForCloseness(1 - Math.abs(body.atmoDensity - idealAtmo) / 0.65);
    const atmoDeltaPct =
      hasTerra && ls?.nativeAtmoDensity !== undefined
        ? Math.round((body.atmoDensity - ls.nativeAtmoDensity) * 100)
        : 0;
    const atmoDeltaHtml =
      Math.abs(atmoDeltaPct) >= 2
        ? ` <span class="terra-delta ${atmoTier}">(${atmoDeltaPct > 0 ? '+' : ''}${atmoDeltaPct}%)</span>`
        : '';
    const atmoMax =
      ls?.nativeAtmoDensity !== undefined
        ? Math.max(0, Math.min(1.0, ls.nativeAtmoDensity + (idealAtmo - ls.nativeAtmoDensity) * MAX_BLEND * 0.85))
        : body.atmoDensity;
    const atmoBarHtml =
      hasTerra && ls?.nativeAtmoDensity !== undefined && Math.abs(atmoMax - ls.nativeAtmoDensity) >= 0.03
        ? renderTerraBar(
            ls.nativeAtmoDensity * 100,
            body.atmoDensity * 100,
            atmoMax * 100,
            idealAtmo * 100,
            atmoTier,
            (v) => `${Math.round(v)}%`,
          )
        : '';

    const radTier = ls ? tierForCloseness(1 - Math.abs(ls.radMr - idealRad) / 45) : 'terra-good';
    const radDeltaMr =
      hasTerra && ls?.nativeRadMr && ls.nativeRadMr > 0
        ? Math.round(ls.radMr - ls.nativeRadMr)
        : 0;
    const radDeltaHtml =
      Math.abs(radDeltaMr) >= 2
        ? ` <span class="terra-delta ${radTier}">(${radDeltaMr > 0 ? '+' : ''}${radDeltaMr} mR)</span>`
        : '';
    const radBarHtml =
      hasTerra && ls?.nativeRadMr && ls.nativeRadMr > 0 && Math.abs(idealRad - ls.nativeRadMr) >= 4
        ? renderTerraBar(
            ls.nativeRadMr,
            ls.radMr,
            ls.nativeRadMr + (idealRad - ls.nativeRadMr) * (MAX_BLEND * 0.65),
            idealRad,
            radTier,
            (v) => `${Math.round(v)} mR`,
          )
        : '';

    const terraCap = ls ? Math.max(45, Math.ceil(ls.terraPct)) : 45;
    const terraTier = ls ? tierForCloseness(ls.terraPct / terraCap) : 'terra-good';
    const terraOverallBarHtml =
      hasTerra && ls
        ? renderTerraBar(0, ls.terraPct, terraCap, terraCap, terraTier, (v) => `+${Math.round(v)}%`)
        : '';

    const wsSeed = body.worldType ? Math.max(1, (body.seed >>> 0) % 999_999) : null;
    const wsLink =
      body.worldType && wsSeed !== null
        ? ` <a href="https://ovidiuvio.github.io/worldsmith/?type=${encodeURIComponent(body.worldType)}&seed=${wsSeed}" target="_blank" rel="noopener" style="color:var(--accent);font-size:0.68rem;font-weight:400;text-decoration:none;margin-left:4px;" title="Open this exact world in Worldsmith">#${wsSeed} ↗</a>`
        : '';
    const wtLabel = body.worldType
      ? `${formatWorldTypeTitle(body.worldType, body.bodyType)} <span style="color:var(--muted);font-weight:400;">(${body.bodyType})</span>${wsLink}`
      : `${body.bodyType}`;
    const classLabel =
      ls?.nativeBodyType && ls.nativeBodyType !== body.bodyType
        ? `${wtLabel} <span class="terra-delta terra-good" title="Terraformed from native ${ls.nativeBodyType}">(was ${ls.nativeBodyType})</span>`
        : wtLabel;

    const liveCells = ls
      ? `
        <div class="insp-stat"><span>Gravity / Rad</span><b>${ls.gravG.toFixed(2)} g • ${Math.round(ls.radMr)} mR${radDeltaHtml}</b>${radBarHtml}</div>
        <div class="insp-stat"><span>Colony / Terra</span><b style="color:${ls.ownerColor}">${ls.owner > 0 ? `${Math.round(ls.popNorm * 100)}% pop` : (ls.inboundMissionOwner ?? 0) > 0 ? `🚀 En route · ETA ${(ls.inboundMissionEtaYr ?? 0).toFixed(1)} yr` : 'Uninhabited'}${ls.terraPct > 0.5 ? ` · <span class="terra-delta ${terraTier}">+${Math.round(ls.terraPct)}% terra</span>` : ''}</b>${terraOverallBarHtml}</div>
        <div class="insp-stat"><span>Orbital Infra</span><b>${ls.hasStargate ? '🌀 Gate ' : ''}${ls.hasJammer ? '📡 ECM ' : ''}${ls.hasStarbase ? '🛡 Base' : !ls.hasStargate && !ls.hasJammer ? 'None' : ''}</b></div>
      `
      : '';

    statsEl.innerHTML = `
      <div class="insp-stat"><span>Classification</span><b>${classLabel}</b></div>
      <div class="insp-stat"><span>Mass / Radius</span><b>${formatAstrophysicalMass(body.massEarth)} • ${formatAstrophysicalRadius(body.radiusEarth)}</b></div>
      <div class="insp-stat"><span>Orbit / Tilt</span><b>${body.orbitAu.toFixed(2)} AU • ${incDeg}°</b></div>
      <div class="insp-stat"><span>Surface Temp</span><b>${Math.round(body.tempK)} K (${Math.round(body.tempK - 273.15)}°C)${tempDeltaHtml}</b>${tempBarHtml}</div>
      <div class="insp-stat"><span>Hydrosphere / Ice</span><b>${Math.round(body.waterPct * 100)}% water${waterDeltaHtml} · ${Math.round(body.icePct * 100)}% ice</b>${waterBarHtml}</div>
      <div class="insp-stat"><span>Atmo / Clouds</span><b>${Math.round(body.atmoDensity * 100)}% atmo${atmoDeltaHtml} · ${Math.round(body.cloudPct * 100)}% clouds</b>${atmoBarHtml}</div>
      <div class="insp-stat"><span>Moons / Rings</span><b>${body.moonsCount} moons · ${body.hasRings ? 'Ringed' : 'No rings'}</b></div>
      <div class="insp-stat"><span>Minerals</span><b>${minStr}</b></div>
      ${liveCells}
    `;
    const curSys = this.activeModalSystem;
    if (curSys) this.appendWorldsmithSurveyBlock(statsEl, body, curSys.star);
  }

  private appendWorldsmithSurveyBlock(
    statsEl: HTMLElement,
    body: SystemBodyView | MoonView,
    star: StarView,
  ): void {
    if (!body.worldType) return;
    const token = `${body.worldType}:${body.seed}`;
    statsEl.dataset.wsSurveyToken = token;
    void getWorldsmithSurvey(body, star).then((s) => {
      if (!s || statsEl.dataset.wsSurveyToken !== token) return;
      const old = statsEl.querySelector('.ws-survey-block');
      if (old) old.remove();

      const physBits: string[] = [];
      if (s.pressureBar !== null) {
        physBits.push(
          s.pressureBar < 1e-4
            ? 'Vacuum'
            : s.pressureBar < 0.1
              ? `${(s.pressureBar * 1000).toFixed(1)} mbar`
              : `${s.pressureBar.toFixed(2)} bar`,
        );
      }
      if (s.density !== null) physBits.push(`${s.density.toFixed(2)} g/cm³`);
      if (s.tidallyLocked) physBits.push('Day: Locked');
      else if (s.dayHours !== null) {
        physBits.push(
          Math.abs(s.dayHours) > 200
            ? `Day: ${(s.dayHours / 24).toFixed(1)}d`
            : `Day: ${s.dayHours.toFixed(1)}h`,
        );
      }

      const atmoHtml = s.atmosphere.length
        ? `<div style="margin-top:6px;">
            <div style="font-size:0.6rem;letter-spacing:0.06em;color:var(--muted);text-transform:uppercase;margin-bottom:3px;">Atmosphere</div>
            ${s.atmosphere
              .map((g) => {
                const pctStr = g.pct >= 10 ? g.pct.toFixed(1) : g.pct >= 0.1 ? g.pct.toFixed(2) : g.pct.toFixed(3);
                return `<div style="display:grid;grid-template-columns:1fr 64px 42px;gap:6px;align-items:center;font-size:0.67rem;margin:2px 0;">
                  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${g.formula ? `<b style="color:#e2e8f0;margin-right:4px;">${g.formula}</b>` : ''}<span style="color:var(--muted);">${g.gas}</span></span>
                  <div style="height:4px;background:rgba(148,163,184,0.16);border-radius:2px;overflow:hidden;"><div style="height:100%;width:${Math.max(2, Math.min(100, g.pct))}%;background:linear-gradient(90deg,#f59e0b,#38bdf8);"></div></div>
                  <span style="text-align:right;font-family:monospace;color:#cbd5e1;">${pctStr}%</span>
                </div>`;
              })
              .join('')}
          </div>`
        : '';

      const hazardsHtml = s.hazards.length
        ? `<div style="margin-top:6px;">
            <div style="font-size:0.6rem;letter-spacing:0.06em;color:var(--muted);text-transform:uppercase;margin-bottom:4px;">Hazards</div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;">
              ${s.hazards
                .map(
                  (h) =>
                    `<span style="font-size:0.64rem;padding:2px 6px;border-radius:999px;border:1px solid ${h.severe ? 'rgba(248,113,113,0.55)' : 'rgba(251,191,36,0.45)'};color:${h.severe ? '#fca5a5' : '#fde68a'};background:${h.severe ? 'rgba(127,29,29,0.28)' : 'rgba(120,53,15,0.22)'};">⚠ ${h.name}</span>`,
                )
                .join('')}
            </div>
          </div>`
        : '';

      const resHtml = s.resources.length
        ? `<div style="margin-top:6px;">
            <div style="font-size:0.6rem;letter-spacing:0.06em;color:var(--muted);text-transform:uppercase;margin-bottom:3px;">Planetary Resources</div>
            ${s.resources
              .map((r) => {
                const pips =
                  r.abundance !== null
                    ? [1, 2, 3, 4, 5]
                        .map(
                          (i) =>
                            `<i style="display:inline-block;width:10px;height:4px;border-radius:1px;background:${i <= r.abundance! ? '#f59e0b' : 'rgba(148,163,184,0.2)'};"></i>`,
                        )
                        .join('')
                    : '';
                return `<div style="display:flex;justify-content:space-between;align-items:center;font-size:0.67rem;margin:2px 0;color:#e2e8f0;">
                  <span>${r.name}</span>
                  <span style="display:inline-flex;gap:2px;">${pips}</span>
                </div>`;
              })
              .join('')}
          </div>`
        : '';

      const wrap = document.createElement('div');
      wrap.className = 'insp-stat ws-survey-block';
      wrap.style.gridColumn = '1 / -1';
      wrap.innerHTML = `
        <span>Planetary Survey${physBits.length ? ` · ${physBits.join(' • ')}` : ''}</span>
        ${s.summary ? `<div style="font-size:0.68rem;line-height:1.4;color:#cbd5e1;margin-top:3px;font-weight:400;">${s.summary}</div>` : ''}
        ${atmoHtml}
        ${hazardsHtml}
        ${resHtml}
      `;
      statsEl.appendChild(wrap);
    });
  }

  private getBodyHabClass(
    body: StarSystemView['bodies'][number],
    isPrimary: boolean,
    primaryHab: number,
  ): string {
    if (body.bodyType === 'Terrestrial' || body.bodyType === 'Oceanic') {
      return isPrimary && primaryHab < 0.45 ? 'hab-terra' : 'hab-ready';
    }
    if (
      body.bodyType === 'Desert' ||
      body.bodyType === 'Ice' ||
      body.bodyType === 'Volcanic' ||
      body.bodyType === 'Rock' ||
      body.bodyType === 'Dwarf'
    ) {
      return isPrimary && primaryHab >= 0.55 ? 'hab-ready' : 'hab-terra';
    }
    return 'hab-none';
  }

  private selectModalItem(which: 'star' | 'star2' | { bodyIdx: number; moonIdx: number | null }): void {
    const sys = this.activeModalSystem;
    if (!sys) return;
    this.activeModalSelection = which;

    // Starbase & stationed fleets orbit the primary colonized world only
    const isPrimaryPlanet =
      typeof which === 'object' && which.moonIdx === null && which.bodyIdx === sys.primaryIndex;
    getEl('sysStarbaseWrap').style.display =
      isPrimaryPlanet && this.activeModalStarbaseTier > 0 ? 'flex' : 'none';
    getEl('sysOrbitFleetsWrap').style.display =
      isPrimaryPlanet && this.activeModalOrbitFleets.length > 0 ? 'flex' : 'none';

    const selectedOrbitKey =
      which === 'star' || which === 'star2' ? which : String(which.bodyIdx);
    getEl('sysOrbitStrip')
      .querySelectorAll<HTMLElement>('.sys-body-card')
      .forEach((el) => {
        el.classList.toggle('selected', el.dataset.sysItem === selectedOrbitKey);
      });

    const statsEl = getEl('sysBodyStats');
    const moonsWrap = getEl('sysMoonsWrap');
    const backBtn = getEl('btnBackToParentPlanet');

    if (which === 'star' || which === 'star2') {
      const st = which === 'star2' && sys.companionStar ? sys.companionStar : sys.star;
      const kindLabel =
        st.starKind === 'BlackHole'
          ? 'Stellar Black Hole'
          : st.starKind === 'Pulsar'
            ? 'Pulsar / Neutron Star'
            : st.starKind === 'WhiteDwarf'
              ? 'White Dwarf'
              : st.starKind === 'BrownDwarf'
                ? 'Brown Dwarf'
                : 'Main Sequence Star';
      getEl('sysSelectedLabel').textContent =
        `${which === 'star2' ? 'Companion Star B' : 'Primary Host'} • ${st.spectralClass}`;
      moonsWrap.style.display = 'none';
      this.sysPreviewRenderer.setTarget({ kind: 'star', star: st }, true);
      statsEl.innerHTML = `
        <div class="insp-stat"><span>Object Type</span><b>${kindLabel}</b></div>
        <div class="insp-stat"><span>Spectral Class</span><b>${st.spectralClass}</b></div>
        <div class="insp-stat"><span>${st.starKind === 'BlackHole' ? 'Disk Temp' : 'Surface Temp'}</span><b>${Math.round(st.tempK)} K</b></div>
        <div class="insp-stat"><span>Mass</span><b>${st.massSolar.toFixed(2)} Msol</b></div>
        <div class="insp-stat"><span>Radius</span><b>${st.radiusSolar < 0.01 ? `${(st.radiusSolar * 696340).toFixed(0)} km` : `${st.radiusSolar.toFixed(2)} Rsol`}</b></div>
        <div class="insp-stat"><span>Luminosity</span><b>${st.luminositySolar.toFixed(3)} Lsol</b></div>
      `;
      return;
    }

    const body = sys.bodies[which.bodyIdx];
    if (!body) return;

    // Populate Moons strip for the parent planet (filtered by Mass Scale tier)
    const allMoons = body.moons ?? [];
    const visibleMoons = allMoons
      .map((moon, mIdx) => ({ moon, mIdx }))
      .filter(({ moon, mIdx }) => {
        const tier = moon.detailTier ?? 2;
        return tier <= this.sysMassScale || which.moonIdx === mIdx;
      });
    if (visibleMoons.length > 0) {
      moonsWrap.style.display = 'flex';
      const hiddenCount = allMoons.length - visibleMoons.length;
      const hiddenTag = hiddenCount > 0 ? ` · +${hiddenCount} tiny` : '';
      getEl('sysMoonsTitle').textContent =
        `Moons of ${body.name.replace(/^System #\d+\s*/, '')} (${visibleMoons.length}/${allMoons.length}${hiddenTag})`;
      backBtn.style.display = which.moonIdx !== null ? 'inline-block' : 'none';
      const moonsStrip = getEl('sysMoonsStrip');
      moonsStrip.innerHTML = '';
      visibleMoons.forEach(({ moon, mIdx }) => {
        const card = document.createElement('div');
        card.className = `sys-moon-card${which.moonIdx === mIdx ? ' selected' : ''}`;
        const shortName = moon.name.replace(/^System #\d+\s*/, '');
        card.innerHTML = `
          <canvas class="sys-moon-thumb" width="64" height="64"></canvas>
          <div class="sys-body-name">${shortName}</div>
          <div class="sys-body-sub">${moon.isIrregular ? 'Captured' : formatWorldTypeTitle(moon.worldType, moon.bodyType)}</div>
        `;
        const mc = card.querySelector<HTMLCanvasElement>('canvas');
        if (mc) {
          renderProceduralThumbnailTo2d(mc, {
            kind: 'moon',
            moon,
            star: sys.star,
            companionStar: sys.companionStar,
          });
        }
        this.prepareOnHover(card, moon, sys.star);
        card.addEventListener('click', () =>
          this.selectModalItem({ bodyIdx: which.bodyIdx, moonIdx: mIdx }),
        );
        moonsStrip.appendChild(card);
      });
    } else {
      moonsWrap.style.display = 'none';
    }

    if (which.moonIdx !== null) {
      const moon = allMoons[which.moonIdx];
      if (!moon) return;
      getEl('sysSelectedLabel').textContent = `${moon.name} (${moon.isIrregular ? 'Captured Moon' : 'Moon'})`;
      this.sysPreviewRenderer.setTarget(
        { kind: 'moon', moon, star: sys.star, companionStar: sys.companionStar },
        true,
      );
      const mWsSeed = moon.worldType ? Math.max(1, (moon.seed >>> 0) % 999_999) : null;
      const mWsLink =
        moon.worldType && mWsSeed !== null
          ? ` <a href="https://ovidiuvio.github.io/worldsmith/?type=${encodeURIComponent(moon.worldType)}&seed=${mWsSeed}" target="_blank" rel="noopener" style="color:var(--accent);font-size:0.68rem;font-weight:400;text-decoration:none;margin-left:4px;" title="Open this exact moon in Worldsmith">#${mWsSeed} ↗</a>`
          : '';
      statsEl.innerHTML = `
        <div class="insp-stat"><span>Classification</span><b>${moon.isIrregular ? 'Captured Irregular Moon' : `${formatWorldTypeTitle(moon.worldType, moon.bodyType)} Moon${mWsLink}`}</b></div>
        <div class="insp-stat"><span>Mass / Radius</span><b>${formatAstrophysicalMass(moon.massEarth)} • ${formatAstrophysicalRadius(moon.radiusEarth)}</b></div>
        <div class="insp-stat"><span>Parent Orbit</span><b>${moon.orbitRadiusPlanet.toFixed(2)} R<sub class="astro-sub">p</sub></b></div>
        <div class="insp-stat"><span>Surface Temp</span><b>${Math.round(moon.tempK)} K (${Math.round(moon.tempK - 273.15)}°C)</b></div>
        <div class="insp-stat"><span>Ice / Water</span><b>${Math.round(moon.icePct * 100)}% ice · ${Math.round(moon.waterPct * 100)}% water</b></div>
        <div class="insp-stat"><span>Atmo / Clouds</span><b>${Math.round(moon.atmoDensity * 100)}% atmo · ${Math.round(moon.cloudPct * 100)}% clouds</b></div>
      `;
      this.appendWorldsmithSurveyBlock(statsEl, moon, sys.star);
      return;
    }

    const isPrimary = which.bodyIdx === sys.primaryIndex;
    const ls = body.liveState;
    getEl('sysSelectedLabel').textContent = `${body.name}${isPrimary ? ' (Primary World)' : ''}`;
    this.sysPreviewRenderer.setTarget(
      { kind: 'body', body, star: sys.star, companionStar: sys.companionStar },
      true,
    );

    const incDeg = Math.abs((body.inclinationRad ?? 0) * (180 / Math.PI)).toFixed(1);
    const minArr = body.mineralRichness ?? [50, 50, 50];
    const minStr = `Fe ${Math.round(minArr[0])}% · Bo ${Math.round(minArr[1])}% · Ge ${Math.round(minArr[2])}%`;

    if (body.bodyType === 'AsteroidBelt' || body.bodyType === 'KuiperBelt') {
      const isKuiper = body.bodyType === 'KuiperBelt';
      statsEl.innerHTML = `
        <div class="insp-stat"><span>Classification</span><b>${isKuiper ? 'Kuiper Belt (Zone)' : `${body.name} (Zone)`}</b></div>
        <div class="insp-stat"><span>Aggregate Mass</span><b>${formatAstrophysicalMass(body.massEarth)}</b></div>
        <div class="insp-stat"><span>Mean Orbit / Tilt</span><b>${body.orbitAu.toFixed(2)} AU • ${incDeg}°</b></div>
        <div class="insp-stat"><span>Mean Temp</span><b>${Math.round(body.tempK)} K (${Math.round(body.tempK - 273.15)}°C)</b></div>
        <div class="insp-stat"><span>Composition</span><b>${isKuiper ? `Ice & Rock (${Math.round(body.icePct * 100)}% ice)` : 'Iron-Nickel & Silicates'}</b></div>
        <div class="insp-stat"><span>Minerals</span><b>${minStr}</b></div>
      `;
      return;
    }

    if (body.bodyType === 'Comet') {
      statsEl.innerHTML = `
        <div class="insp-stat"><span>Classification</span><b>Eccentric Comet</b></div>
        <div class="insp-stat"><span>Mass / Radius</span><b>${formatAstrophysicalMass(body.massEarth)} • ${formatAstrophysicalRadius(body.radiusEarth)}</b></div>
        <div class="insp-stat"><span>Orbit / Tilt</span><b>${body.orbitAu.toFixed(2)} AU • ${incDeg}° (e=${(body.eccentricity ?? 0.5).toFixed(2)})</b></div>
        <div class="insp-stat"><span>Surface Temp</span><b>${Math.round(body.tempK)} K (${Math.round(body.tempK - 273.15)}°C)</b></div>
        <div class="insp-stat"><span>Volatile Ice</span><b>${Math.round(body.icePct * 100)}% · Dual Dust + Ion Tail</b></div>
        <div class="insp-stat"><span>Minerals</span><b>${minStr}</b></div>
      `;
      return;
    }

    if (body.bodyType === 'MinorAsteroid') {
      const isIcy = body.icePct > 0.2;
      statsEl.innerHTML = `
        <div class="insp-stat"><span>Classification</span><b>${isIcy ? 'Icy Centaur / Minor Body' : 'Individual Minor Asteroid'}</b></div>
        <div class="insp-stat"><span>Mass / Radius</span><b>${formatAstrophysicalMass(body.massEarth)} • ${formatAstrophysicalRadius(body.radiusEarth)}</b></div>
        <div class="insp-stat"><span>Orbit / Tilt</span><b>${body.orbitAu.toFixed(2)} AU • ${incDeg}° (e=${(body.eccentricity ?? 0.15).toFixed(2)})</b></div>
        <div class="insp-stat"><span>Surface Temp</span><b>${Math.round(body.tempK)} K (${Math.round(body.tempK - 273.15)}°C)</b></div>
        <div class="insp-stat"><span>Composition</span><b>${isIcy ? `Water/Methane Ice (${Math.round(body.icePct * 100)}%)` : 'Silicate / Metallic Rock'}</b></div>
        <div class="insp-stat"><span>Minerals</span><b>${minStr}</b></div>
      `;
      return;
    }

    this.renderRegularBodyStatsHtml(statsEl, body, ls);
  }

  private setFleetModalMode(mode: ShipViewMode): void {
    this.modalShipRenderer.setMode(mode);
    getEl('fleetModeSolid').classList.toggle('active', mode === 'solid');
    getEl('fleetModeBlueprint').classList.toggle('active', mode === 'blueprint');
  }

  private getReportsRightInset(): number {
    const drawer = getEl('drawerReports');
    return drawer.classList.contains('open') && window.innerWidth > 768
      ? drawer.getBoundingClientRect().width
      : 0;
  }

  private focusWorldPointOnMap(x: number, y: number, pad = 55): void {
    this.callbacks.onFocusWorldRegion(x - pad, y - pad, x + pad, y + pad, this.getReportsRightInset());
  }

  private focusWorldBoxOnMap(minX: number, minY: number, maxX: number, maxY: number): void {
    this.callbacks.onFocusWorldRegion(minX, minY, maxX, maxY, this.getReportsRightInset());
  }

  private async focusFleetRouteOnMap(
    fleetId: number,
    fallbackFromIdx: number | null,
    fallbackTargetIdx: number | null,
  ): Promise<void> {
    const fl = await this.callbacks.getFleetById(fleetId);
    const fromIdx = fl ? fl.from : fallbackFromIdx;
    const targetIdx = fl ? fl.target : fallbackTargetIdx;
    const [fromPl, targetPl] = await Promise.all([
      fromIdx !== null ? this.callbacks.getPlanetDetail(fromIdx) : Promise.resolve(null),
      targetIdx !== null ? this.callbacks.getPlanetDetail(targetIdx) : Promise.resolve(null),
    ]);
    const xs: number[] = [];
    const ys: number[] = [];
    if (fl) {
      xs.push(fl.x);
      ys.push(fl.y);
    }
    if (fromPl) {
      xs.push(fromPl.x);
      ys.push(fromPl.y);
    }
    if (targetPl) {
      xs.push(targetPl.x);
      ys.push(targetPl.y);
    }
    if (xs.length === 0) return;

    // If the fleet already arrived at its destination, select the destination planet & refresh table
    if (!fl && targetIdx !== null) {
      this.callbacks.onSelectObject({ kind: 'planet', index: targetIdx });
      if (this.lastHud) this.renderOpenDrawers(this.lastHud);
    }

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    const drawer = getEl('drawerReports');
    const rightInset =
      drawer.classList.contains('open') && window.innerWidth > 768
        ? drawer.getBoundingClientRect().width
        : 0;
    this.callbacks.onFocusWorldRegion(minX, minY, maxX, maxY, rightInset);
  }

  private setFleetPreviewExpanded(expanded: boolean): void {
    const box = getEl('fleetPreviewBox');
    box.classList.toggle('expanded', expanded);
    const card = box.closest<HTMLElement>('.sys-modal-card');
    card?.classList.toggle('has-expanded-preview', expanded);
    getEl('btnToggleFleetExpand').textContent = expanded ? '↙ Collapse' : '⛶ Expand';
    getEl('fleetPreviewHint').textContent = expanded
      ? 'Drag to orbit · Scroll to zoom · Dbl-click or Esc to collapse'
      : 'Drag to orbit · Scroll to zoom · Dbl-click to expand';
  }

  public async openFleetView(fleetId: number): Promise<void> {
    this.activeModalFleetId = fleetId;
    this.setFleetPreviewExpanded(false);
    this.modalShipRenderer.resetCamera();
    this.setFleetModalMode('solid');
    getEl('planetInspector').style.display = 'none';
    getEl('inspShipWrap').style.display = 'none';
    this.inspShipRenderer.stop();
    getEl('fleetModal').style.display = 'flex';
    this.modalShipRenderer.start();
    if (this.lastHud) {
      await this.refreshFleetModal(this.lastHud, true);
    }
  }

  public closeFleetView(): void {
    this.activeModalFleetId = null;
    this.fleetModalReqSeq++;
    this.setFleetPreviewExpanded(false);
    getEl('fleetModal').style.display = 'none';
    this.modalShipRenderer.stop();
    if (this.selection && this.lastHud) {
      void this.updateInspector(this.lastHud);
    }
  }

  private async refreshFleetModal(hud: HudSnapshot, isInitial: boolean): Promise<void> {
    const fleetId = this.activeModalFleetId;
    if (fleetId === null) return;
    const seq = ++this.fleetModalReqSeq;
    const fl = await this.callbacks.getFleetById(fleetId);
    if (seq !== this.fleetModalReqSeq || this.activeModalFleetId !== fleetId) return;

    if (!fl) {
      if (isInitial) {
        this.closeFleetView();
      } else {
        getEl('fleetModalSub').textContent = 'Fleet arrived at destination or destroyed in combat';
      }
      return;
    }

    const emp = hud.empires[fl.emp - 1];
    const minNames = ['Ironium', 'Boranium', 'Germanium'];
    const isSalvage = fl.type === 'freight' && Boolean(fl.salvageMode);
    const salvageCargo = Math.round((fl.cargoIron ?? 0) + (fl.cargoBora ?? 0) + (fl.cargoGerm ?? 0));
    const hullName = emp
      ? fl.type === 'battleship'
        ? emp.loadout.battleshipHull
        : fl.type === 'cruiser'
          ? emp.loadout.cruiserHull
          : fl.type === 'bomber'
            ? emp.loadout.bomberHull
            : fl.type === 'freight'
              ? isSalvage
                ? 'Salvage Freighter'
                : `Freighter (${minNames[fl.minType] ?? 'Mineral'})`
              : 'Colony Ship'
      : FLEET_LABELS[fl.type];

    const hpRatio = fl.maxPower > 0 ? Math.max(0, Math.min(1, fl.power / fl.maxPower)) : 1;
    const hpPct = Math.round(hpRatio * 100);
    const isArmed = fl.type === 'cruiser' || fl.type === 'battleship' || fl.type === 'bomber';
    const cloakFrac = emp ? (isArmed ? emp.loadout.cloakArmedPct : emp.loadout.cloakUnarmedPct) : 0;
    const tachFrac = emp ? emp.loadout.tachyonReductionPct : 0;
    const jamFrac = emp ? emp.loadout.torpedoJammingPct : 0;

    this.modalShipRenderer.setState({
      fleetClass: fl.type,
      empireColor: emp?.color ?? '#38bdf8',
      hpRatio,
      cloakPct: cloakFrac,
      jammerPct: jamFrac,
      cargoMineralType: fl.type === 'freight' ? fl.minType : undefined,
    });

    const targetPl = await this.callbacks.getPlanetDetail(fl.target);
    if (seq !== this.fleetModalReqSeq || this.activeModalFleetId !== fleetId) return;
    const dist = fl.orbiting
      ? 0
      : fl.salvageMode === 1
        ? Math.hypot(fl.steerX - fl.x, fl.steerY - fl.y)
        : targetPl
          ? Math.hypot(targetPl.x - fl.x, targetPl.y - fl.y)
          : 0;
    const eta = dist / Math.max(1, this.lastConfig.fleetSpeed);
    const missionTxt = fl.orbiting
      ? `🛰 Stationed in Orbit (#${fl.target + 1})`
      : fl.salvageMode === 1
        ? '✦ Salvage Outbound'
        : fl.salvageMode === 2
          ? '✦ Salvage Return'
          : fl.type === 'freight'
            ? `■ Transport ${minNames[fl.minType] ?? 'Minerals'}`
            : fl.type === 'col'
              ? targetPl && targetPl.owner === fl.emp
                ? '● Reinforce Colony'
                : '● Colonize'
              : fl.hunting
                ? '🎯 Intercept Fleet'
                : fl.type === 'bomber'
                  ? '★ Orbital Bombardment'
                  : '⚔ Planetary Assault';
    const routeTag = !fl.orbiting && fl.whRoute >= 0 ? ' (🌀 WH)' : !fl.orbiting && fl.usedWh ? ' (⚡ Jump)' : '';
    const routeTxt = fl.orbiting
      ? `Orbit #${fl.target + 1} (Docked)`
      : fl.salvageMode === 1
        ? `#${fl.from + 1} → (${Math.round(fl.steerX)}, ${Math.round(fl.steerY)}) (${eta.toFixed(1)} yr)`
        : fl.salvageMode === 2
          ? `Wreck → #${fl.target + 1} (${eta.toFixed(1)} yr)`
          : `#${fl.from + 1} → #${fl.target + 1} (${eta.toFixed(1)} yr)`;
    const cargoTxt = isSalvage
      ? `${salvageCargo} / ${Math.round(fl.maxPower)} kT (I:${Math.round(fl.cargoIron ?? 0)} B:${Math.round(fl.cargoBora ?? 0)} G:${Math.round(fl.cargoGerm ?? 0)})`
      : fl.type === 'freight'
        ? fl.orbiting
          ? `0 / ${Math.round(fl.maxPower)} kT (Idle)`
          : `${Math.round(fl.power)} kT ${minNames[fl.minType] ?? ''}`
        : `${Math.round(fl.power)} / ${Math.round(fl.maxPower)} (${hpPct}%)`;
    const upkeepTxt = fl.upkeep !== undefined ? ` · Upkeep ${fl.upkeep.toFixed(1)} Res/yr` : '';

    const fleetLabel = `Fleet F#${fl.id} • ${isSalvage ? 'Salvage Freighter' : FLEET_LABELS[fl.type]}`;
    getEl('fleetModalTitle').textContent = `🚀 Fleet F#${fl.id} • ${isSalvage ? '✦ Salvage Freighter' : FLEET_LABELS[fl.type]}`;
    getEl('fleetExpandedLabel').textContent = fleetLabel;
    getEl('fleetModalSub').textContent = `${hullName} • ${emp ? emp.name : `Empire #${fl.emp}`} • ${missionTxt}${routeTag}${upkeepTxt}`;

    getEl('fleetModalStats').innerHTML = `
      <div class="insp-stat"><span>Owner</span><b style="color:${emp?.color ?? '#e2e8f0'}">${emp ? `${emp.name} (${shortPrt(emp.prt)})` : `Empire #${fl.emp}`}</b></div>
      <div class="insp-stat"><span>Hull / Upkeep</span><b>${hullName}${fl.upkeep !== undefined ? ` (${fl.upkeep.toFixed(1)} R/yr)` : ''}</b></div>
      <div class="insp-stat"><span>Route &amp; ETA</span><b>${routeTxt}</b></div>
      <div class="insp-stat"><span>Mission / Dist</span><b>${missionTxt}${routeTag}${fl.orbiting ? '' : ` · ${Math.round(dist)} ly`}</b></div>
      <div class="insp-stat"><span>${fl.type === 'freight' ? 'Cargo Hold' : 'Power / HP'}</span><b style="color:${isSalvage ? '#c084fc' : 'var(--accent)'}">${cargoTxt}</b></div>
      <div class="insp-stat"><span>EW (Cloak / Tach / Jam)</span><b>${Math.round(cloakFrac * 100)}% / ${Math.round(tachFrac * 100)}% / ${Math.round(jamFrac * 100)}%</b></div>
    `;

    if (emp) {
      const lo = emp.loadout;
      const rangeVal =
        fl.type === 'battleship'
          ? lo.rangeBattleship
          : fl.type === 'cruiser'
            ? lo.rangeCruiser
            : fl.type === 'bomber'
              ? lo.rangeBomber
              : lo.rangeCol;
      getEl('fleetModalLoadout').innerHTML = `
        <div class="insp-stat"><span>Propulsion</span><b>${lo.engine}</b></div>
        <div class="insp-stat"><span>${fl.type === 'bomber' ? 'Ordnance / Bombs' : 'Weapons'}</span><b>${fl.type === 'bomber' ? lo.bomb : lo.weapon}</b></div>
        <div class="insp-stat"><span>Armor / Shields</span><b>${lo.armor} / ${lo.shield}</b></div>
        <div class="insp-stat"><span>Scanner</span><b>${lo.scanner}</b></div>
        <div class="insp-stat"><span>Fuel Range</span><b>${Math.round(rangeVal)} ly</b></div>
        <div class="insp-stat"><span>Stargate Network</span><b>${lo.stargate}</b></div>
      `;
    } else {
      getEl('fleetModalLoadout').innerHTML = '';
    }
  }

  private syncInspectorBackButton(): void {
    const btn = getEl('btnBackInspector');
    if (this.inspectorBackTarget && this.selection !== null) {
      btn.style.display = 'inline-block';
      btn.textContent = this.inspectorBackTarget.label;
    } else {
      btn.style.display = 'none';
    }
  }

  private closeOrBackInspector(): void {
    if (this.inspectorBackTarget) {
      const target = this.inspectorBackTarget;
      this.inspectorBackTarget = null;
      this.callbacks.onSelectObject(target.selection);
      if (Number.isFinite(target.x) && Number.isFinite(target.y)) {
        this.focusWorldPointOnMap(target.x, target.y, 45);
      }
      return;
    }
    this.callbacks.onSelectObject(null);
  }

  private async updateInspector(hud: HudSnapshot): Promise<void> {
    const sel = this.selection;
    const reqSeq = ++this.inspectorReqSeq;
    const insp = getEl('planetInspector');
    const inspGrid = insp.querySelector<HTMLElement>('.insp-grid');
    const sysWrap = getEl('inspSystemWrap');
    const minWrap = getEl('inspMineralsWrap');
    const debrisInboundWrap = getEl('inspDebrisInboundWrap');
    const debrisHistWrap = getEl('inspDebrisHistoryWrap');
    const planetFleetsWrap = getEl('inspPlanetFleetsWrap');
    if (!sel || this.activeModalFleetId !== null) {
      insp.style.display = 'none';
      insp.classList.remove('system-drawer');
      sysWrap.style.display = 'none';
      getEl('inspGlobeWrap').style.display = 'none';
      getEl('inspShipWrap').style.display = 'none';
      debrisInboundWrap.style.display = 'none';
      debrisHistWrap.style.display = 'none';
      planetFleetsWrap.style.display = 'none';
      this.inspShipRenderer.stop();
      return;
    }

    if (sel.kind !== 'debris') {
      debrisInboundWrap.style.display = 'none';
      debrisHistWrap.style.display = 'none';
    }
    if (sel.kind !== 'planet') {
      insp.classList.remove('system-drawer');
      sysWrap.style.display = 'none';
      if (inspGrid) inspGrid.style.display = 'grid';
      planetFleetsWrap.style.display = 'none';
    }

    if (sel.kind === 'planet') {
      getEl('inspShipWrap').style.display = 'none';
      this.inspShipRenderer.stop();
      if (sel.index < 0 || sel.index >= hud.planetCount) {
        insp.style.display = 'none';
        insp.classList.remove('system-drawer');
        sysWrap.style.display = 'none';
        getEl('inspGlobeWrap').style.display = 'none';
        return;
      }
      const [pl, sys, orbitFleets] = await Promise.all([
        this.callbacks.getPlanetDetail(sel.index),
        this.callbacks.getStarSystem(sel.index),
        this.callbacks.getPlanetFleets(sel.index),
      ]);
      if (reqSeq !== this.inspectorReqSeq || !this.selection) return;
      if (!pl) {
        insp.style.display = 'none';
        insp.classList.remove('system-drawer');
        sysWrap.style.display = 'none';
        getEl('inspGlobeWrap').style.display = 'none';
        return;
      }

      // Full-height Left Star System Drawer: scrollable list of star(s) + all orbiting bodies
      // (no mineral bars / factories clutter; none pre-selected; color-coded habitability)
      insp.style.display = 'flex';
      insp.classList.add('system-drawer');
      sysWrap.style.display = 'flex';
      getEl('inspGlobeWrap').style.display = 'none';
      if (inspGrid) inspGrid.style.display = 'none';
      minWrap.style.display = 'none';

      const emp = pl.owner > 0 ? hud.empires[pl.owner - 1] : null;
      insp.style.borderLeftColor = emp ? emp.color : 'var(--accent)';
      getEl('inspTitle').textContent = `System #${pl.id}`;

      const colonizedCount = sys
        ? sys.bodies.filter((b) => b.liveState && b.liveState.owner > 0).length
        : emp
          ? 1
          : 0;
      const infraTags: string[] = [];
      if (colonizedCount > 1) infraTags.push(`${colonizedCount} colonies`);
      if ((pl.starbaseTier ?? 0) > 0) infraTags.push(`🛡 ${pl.starbaseName ?? 'Starbase'}`);
      if (pl.hasGate) infraTags.push('🌀 Gate');
      if (pl.hasEcmJammer) infraTags.push('📡 ECM');
      if (orbitFleets.length > 0) infraTags.push(`🛰 ${orbitFleets.length}`);
      const ownerEl = getEl('inspSysOwner');
      ownerEl.style.color = emp ? emp.color : 'var(--muted)';
      const ownerLabel = emp ? `${emp.name} (${shortPrt(emp.prt)})` : 'Uninhabited';
      ownerEl.textContent = infraTags.length > 0 ? `${ownerLabel} · ${infraTags.join(' ')}` : ownerLabel;

      if (sys) {
        const compTag = sys.companionStar ? ` + ${sys.companionStar.spectralClass}` : '';
        const starSummary =
          sys.star.starKind === 'BlackHole'
            ? `Black Hole • ${sys.star.massSolar.toFixed(1)} Msol`
            : `${sys.star.spectralClass}${compTag} • ${Math.round(sys.star.tempK)} K`;
        const totalObj = sys.bodies.length + 1 + (sys.companionStar ? 1 : 0);
        getEl('inspSysMeta').textContent = `${starSummary} • ${totalObj} objects`;

        // Structural key only (never popNorm or ETA!) so changing numbers never re-renders all 20 WebGL2 thumbnails
        const colStructSig = sys.bodies
          .map((b, bi) => {
            if (!b.liveState) return '';
            if (b.liveState.owner > 0) return `${bi}:${b.liveState.owner}`;
            if ((b.liveState.inboundMissionOwner ?? 0) > 0) return `${bi}:m${b.liveState.inboundMissionOwner}`;
            return '';
          })
          .filter(Boolean)
          .join(',');
        const stripKey = `${pl.id}:${sys.systemSeed}:${pl.owner}:${pl.starbaseTier ?? 0}:${pl.hasGate ? 1 : 0}:${pl.hasEcmJammer ? 1 : 0}:${colStructSig}`;
        if (stripKey !== this.lastSystemStripKey) {
          this.lastSystemStripKey = stripKey;
          const strip = getEl('inspSystemStrip');
          strip.innerHTML = '';
          const planetIdx = sel.index;

          // 1. Primary Star
          const starLabel =
            sys.star.starKind === 'BlackHole'
              ? 'Black Hole'
              : sys.star.starKind === 'Pulsar'
                ? `${sys.star.spectralClass} Pulsar`
                : sys.star.starKind === 'WhiteDwarf'
                  ? `${sys.star.spectralClass} White Dwarf`
                  : sys.star.starKind === 'BrownDwarf'
                    ? `${sys.star.spectralClass} Brown Dwarf`
                    : `${sys.star.spectralClass} Star`;
          const starCard = document.createElement('div');
          starCard.className = 'insp-sys-card hab-star';
          starCard.innerHTML = `
            <canvas class="sys-body-thumb" width="80" height="80"></canvas>
            <div class="sys-body-meta">
              <div class="sys-body-name">${starLabel}</div>
              <div class="sys-body-sub">${sys.star.starKind === 'BlackHole' ? `${sys.star.massSolar.toFixed(1)} Msol` : `${Math.round(sys.star.tempK)} K · ${sys.star.massSolar.toFixed(2)} Msol`}</div>
            </div>
          `;
          const sc = starCard.querySelector<HTMLCanvasElement>('canvas');
          if (sc) renderProceduralThumbnailTo2d(sc, { kind: 'star', star: sys.star });
          starCard.addEventListener('click', () => void this.openSystemView(planetIdx, undefined, 'star', 'bodies'));
          strip.appendChild(starCard);

          // 1b. Optional Companion Star
          if (sys.companionStar) {
            const st2 = sys.companionStar;
            const st2Card = document.createElement('div');
            st2Card.className = 'insp-sys-card hab-star';
            st2Card.innerHTML = `
              <canvas class="sys-body-thumb" width="80" height="80"></canvas>
              <div class="sys-body-meta">
                <div class="sys-body-name">${st2.spectralClass} Companion</div>
                <div class="sys-body-sub">${Math.round(st2.tempK)} K · ${st2.massSolar.toFixed(2)} Msol</div>
              </div>
            `;
            const sc2 = st2Card.querySelector<HTMLCanvasElement>('canvas');
            if (sc2) renderProceduralThumbnailTo2d(sc2, { kind: 'star', star: st2 });
            st2Card.addEventListener('click', () => void this.openSystemView(planetIdx, undefined, 'star2', 'bodies'));
            strip.appendChild(st2Card);
          }

          // 2. All Orbiting Bodies (color-coded by habitability class, none selected by default)
          sys.bodies.forEach((body, idx) => {
            const isPrimary = idx === sys.primaryIndex;
            const habClass = this.getBodyHabClass(body, isPrimary, pl.hab);
            const card = document.createElement('div');
            // Ignore quick map selections and pointer sweeps across the strip.
            const prepare = () => {
              if (card.isConnected && !this.isFullModalOpen()) {
                this.sysPreviewRenderer.prepareWorldsmithBody(body, sys.star);
              }
            };
            if (isPrimary) window.setTimeout(() => {
              if (!strip.querySelector('.insp-sys-card:hover')) prepare();
            }, 650);
            this.prepareOnHover(card, body, sys.star);
            card.className = `insp-sys-card ${habClass}`;
            card.dataset.bodyIdx = String(idx);
            card.dataset.detailTier = String(body.detailTier ?? 1);
            card.dataset.isPrimary = isPrimary ? '1' : '0';
            const ls = body.liveState;
            const bodyEmp = ls && ls.owner > 0 ? this.lastHud?.empires[ls.owner - 1] ?? null : null;
            const icons =
              (ls?.hasStargate ? ' 🌀' : '') +
              (ls?.hasJammer ? ' 📡' : '') +
              (ls?.hasStarbase ? ' 🛡' : '');
            const colonyBadge =
              ls && ls.owner > 0
                ? ` <span class="colony-badge" style="color:${bodyEmp?.color ?? ls.ownerColor};border-color:${bodyEmp?.color ?? ls.ownerColor}66;background:${bodyEmp?.color ?? ls.ownerColor}1f" title="Colonized by ${bodyEmp?.name ?? 'Empire'}">● ${Math.round(ls.popNorm * 100)}%</span>`
                : ls && (ls.inboundMissionOwner ?? 0) > 0
                  ? ` <span class="colony-badge" style="color:${ls.ownerColor};border-color:${ls.ownerColor}66;background:${ls.ownerColor}18" title="Colonization expedition in transit (ETA ${(ls.inboundMissionEtaYr ?? 0).toFixed(1)} yr)">🚀 ${(ls.inboundMissionEtaYr ?? 0).toFixed(1)}y</span>`
                  : '';
            const moonTag = body.moonsCount > 0 ? ` · ${body.moonsCount}m` : '';
            const shortName = body.name.replace(/^System #\d+\s*/, '');
            const massTag = body.massEarth > 0 ? ` · ${formatAstrophysicalMass(body.massEarth)}` : '';
            card.innerHTML = `
              <canvas class="sys-body-thumb" width="80" height="80"></canvas>
              <div class="sys-body-meta">
                <div class="sys-body-name" title="${body.name}">${isPrimary ? '★ ' : ''}${shortName} <span style="color:var(--muted);font-weight:400;font-size:0.65rem;">${formatWorldTypeTitle(body.worldType, body.bodyType)}</span>${colonyBadge}</div>
                <div class="sys-body-sub">${body.orbitAu.toFixed(2)} AU${massTag}${moonTag}${icons}</div>
              </div>
            `;
            const bc = card.querySelector<HTMLCanvasElement>('canvas');
            if (bc) {
              renderProceduralThumbnailTo2d(bc, {
                kind: 'body',
                body,
                star: sys.star,
                companionStar: sys.companionStar,
              });
            }
            card.addEventListener('click', () =>
              void this.openSystemView(planetIdx, undefined, { bodyIdx: idx, moonIdx: null }, 'bodies'),
            );
            strip.appendChild(card);
          });
          this.applySystemMassScale(this.sysMassScale);
        } else {
          // Fast in-place population % / inbound mission ETA update with ZERO thumbnail re-rendering
          const strip = getEl('inspSystemStrip');
          sys.bodies.forEach((body, idx) => {
            const ls = body.liveState;
            const badge = strip.querySelector<HTMLElement>(
              `.insp-sys-card[data-body-idx="${idx}"] .colony-badge`,
            );
            if (!badge) return;
            if (ls && ls.owner > 0) {
              const txt = `● ${Math.round(ls.popNorm * 100)}%`;
              if (badge.textContent !== txt) badge.textContent = txt;
            } else if (ls && (ls.inboundMissionOwner ?? 0) > 0) {
              const txt = `🚀 ${(ls.inboundMissionEtaYr ?? 0).toFixed(1)}y`;
              if (badge.textContent !== txt) badge.textContent = txt;
            }
          });
        }
      } else {
        getEl('inspSysMeta').textContent = 'System data unavailable';
      }

      if (orbitFleets.length > 0) {
        planetFleetsWrap.style.display = 'flex';
        const arrow = this.planetFleetsExpanded ? '▾' : '▸';
        getEl('inspOrbitToggleLabel').textContent = `${arrow} Orbiting Fleets (${orbitFleets.length})`;
        const hint = getEl('btnTogglePlanetFleets').querySelector('.insp-wreck-hint');
        if (hint) hint.textContent = this.planetFleetsExpanded ? 'Hide' : 'Show';
        getEl('inspPlanetFleetsBody').style.display = this.planetFleetsExpanded ? 'block' : 'none';
        const classColors: Record<FleetClass, string> = {
          battleship: '#f87171',
          cruiser: '#93c5fd',
          bomber: '#34d399',
          freight: '#c084fc',
          col: '#fbbf24',
        };
        getEl('inspPlanetFleetsTbody').innerHTML = orbitFleets
          .map((fl) => {
            const hpPct = fl.maxPower > 0 ? Math.round((fl.power / fl.maxPower) * 100) : 100;
            const col = classColors[fl.type] ?? '#e2e8f0';
            const statTxt =
              fl.type === 'freight'
                ? `Cap ${Math.round(fl.maxPower)} kT`
                : `${Math.round(fl.power)} (${hpPct}%)`;
            return `<tr data-fleet-id="${fl.id}" title="Open 3D Fleet View">
              <td>F#${fl.id}</td>
              <td style="color:${col};font-weight:bold;">${FLEET_LABELS[fl.type]}</td>
              <td>${statTxt}</td>
            </tr>`;
          })
          .join('');
      } else {
        planetFleetsWrap.style.display = 'none';
      }
      return;
    }

    if (sel.kind === 'fleet') {
      getEl('inspGlobeWrap').style.display = 'none';
      const fl = await this.callbacks.getFleetById(sel.id);
      if (reqSeq !== this.inspectorReqSeq || !this.selection) return;
      if (!fl) {
        this.selection = null;
        insp.style.display = 'none';
        getEl('inspShipWrap').style.display = 'none';
        this.inspShipRenderer.stop();
        return;
      }
      insp.style.display = 'flex';
      minWrap.style.display = 'none';
      const emp = hud.empires[fl.emp - 1];
      insp.style.borderLeftColor = emp ? emp.color : '#38bdf8';
      const minNames = ['Ironium', 'Boranium', 'Germanium'];
      const hullName = emp
        ? fl.type === 'battleship'
          ? emp.loadout.battleshipHull
          : fl.type === 'cruiser'
            ? emp.loadout.cruiserHull
            : fl.type === 'bomber'
              ? emp.loadout.bomberHull
              : fl.type === 'freight'
                ? fl.salvageMode
                  ? 'Salvage Freighter'
                  : `Freighter (${minNames[fl.minType] ?? 'Mineral'})`
                : 'Colony Ship'
        : FLEET_LABELS[fl.type];
      const hpRatio = fl.maxPower > 0 ? Math.max(0, Math.min(1, fl.power / fl.maxPower)) : 1;
      const hpPct = Math.round(hpRatio * 100);
      const isArmed = fl.type === 'cruiser' || fl.type === 'battleship' || fl.type === 'bomber';
      const cloakFrac = emp ? (isArmed ? emp.loadout.cloakArmedPct : emp.loadout.cloakUnarmedPct) : 0;
      const tachFrac = emp ? emp.loadout.tachyonReductionPct : 0;
      const jamFrac = emp ? emp.loadout.torpedoJammingPct : 0;
      const cloakPct = Math.round(cloakFrac * 100);
      const tachPct = Math.round(tachFrac * 100);
      const jamPct = Math.round(jamFrac * 100);

      getEl('inspShipWrap').style.display = 'block';
      getEl('inspShipClassBadge').textContent = FLEET_LABELS[fl.type];
      getEl('inspShipHullBadge').textContent = hullName;
      const ewBadges: string[] = [];
      if (cloakPct > 0) ewBadges.push(`Cloak ${cloakPct}%`);
      if (jamPct > 0) ewBadges.push(`Jam ${jamPct}%`);
      ewBadges.push(`HP ${hpPct}%`);
      getEl('inspShipEwBadge').textContent = ewBadges.join(' · ');
      this.inspShipRenderer.setState({
        fleetClass: fl.type,
        empireColor: emp?.color ?? '#38bdf8',
        hpRatio,
        cloakPct: cloakFrac,
        jammerPct: jamFrac,
        cargoMineralType: fl.type === 'freight' ? fl.minType : undefined,
      });
      this.inspShipRenderer.start();

      const isSalvage = fl.type === 'freight' && Boolean(fl.salvageMode);
      const salvageCargo = Math.round((fl.cargoIron ?? 0) + (fl.cargoBora ?? 0) + (fl.cargoGerm ?? 0));
      getEl('inspTitle').textContent = `Fleet F#${fl.id} • ${isSalvage ? '✦ Salvage Freighter' : FLEET_LABELS[fl.type]}`;
      this.setInspCell(0, 'Owner', emp ? `${emp.name} (${shortPrt(emp.prt)})` : `Empire #${fl.emp}`, emp ? emp.color : '#e2e8f0');
      this.setInspCell(1, 'Hull / Upkeep', `${hullName}${fl.upkeep !== undefined ? ` (${fl.upkeep.toFixed(1)}R/yr)` : ''}`);
      this.setInspCell(
        2,
        fl.type === 'freight' ? 'Cargo' : 'Power / HP',
        isSalvage
          ? `${salvageCargo} / ${Math.round(fl.maxPower)} kT`
          : fl.type === 'freight'
            ? fl.orbiting
              ? `0 / ${Math.round(fl.maxPower)} kT (Docked)`
              : `${Math.round(fl.power)} kT (${minNames[fl.minType] ?? 'Mineral'})`
            : `${Math.round(fl.power)} / ${Math.round(fl.maxPower)} (${hpPct}%)`,
        isSalvage ? '#c084fc' : 'var(--accent)',
      );
      const targetPl = await this.callbacks.getPlanetDetail(fl.target);
      if (reqSeq !== this.inspectorReqSeq || !this.selection) return;
      const dist = fl.orbiting
        ? 0
        : fl.salvageMode === 1
          ? Math.hypot(fl.steerX - fl.x, fl.steerY - fl.y)
          : targetPl
            ? Math.hypot(targetPl.x - fl.x, targetPl.y - fl.y)
            : 0;
      const eta = dist / Math.max(1, this.lastConfig.fleetSpeed);
      const routeTxt = fl.orbiting
        ? `Orbit #${fl.target + 1} (Docked)`
        : fl.salvageMode === 1
          ? `#${fl.from + 1}→(${Math.round(fl.steerX)},${Math.round(fl.steerY)}) (${eta.toFixed(1)}yr)`
          : fl.salvageMode === 2
            ? `Wreck→#${fl.target + 1} (${eta.toFixed(1)}yr)`
            : `#${fl.from + 1}→#${fl.target + 1} (${eta.toFixed(1)}yr)`;
      this.setInspCell(3, 'Route / ETA', routeTxt);
      const missionTxt = fl.orbiting
        ? '🛰 Orbiting / Garrison'
        : fl.salvageMode === 1
          ? '✦ Salvage Outbound'
          : fl.salvageMode === 2
            ? '✦ Salvage Return'
            : fl.type === 'freight'
              ? `■ Transport ${minNames[fl.minType] ?? 'Minerals'}`
              : fl.type === 'col'
                ? targetPl && targetPl.owner === fl.emp
                  ? '● Reinforce Colony'
                  : '● Colonize'
                : fl.hunting
                  ? '🎯 Intercept Fleet'
                  : fl.type === 'bomber'
                    ? '★ Orbital Bombardment'
                    : '⚔ Planetary Assault';
      const routeTag = !fl.orbiting && fl.whRoute >= 0 ? ' (🌀 WH)' : !fl.orbiting && fl.usedWh ? ' (⚡ Jump)' : '';
      this.setInspCell(4, 'Mission / Dist', fl.orbiting ? missionTxt : `${missionTxt}${routeTag} • ${Math.round(dist)}ly`);
      this.setInspCell(5, 'EW (Cloak/Tach/Jam)', `${cloakPct}% / ${tachPct}% / ${jamPct}%`);
      return;
    }

    getEl('inspGlobeWrap').style.display = 'none';
    getEl('inspShipWrap').style.display = 'none';
    this.inspShipRenderer.stop();

    if (sel.kind === 'wormhole') {
      const wh = hud.wormholes[sel.index];
      if (!wh) {
        this.selection = null;
        insp.style.display = 'none';
        return;
      }
      insp.style.display = 'flex';
      minWrap.style.display = 'none';
      insp.style.borderLeftColor = '#d946ef';
      const span = Math.hypot(wh.x2 - wh.x1, wh.y2 - wh.y1);
      getEl('inspTitle').textContent = `🌀 Wormhole #${sel.index + 1}`;
      this.setInspCell(0, 'Type', 'Natural Wormhole', '#f0abfc');
      this.setInspCell(1, 'Span Distance', `${Math.round(span)} ly`, 'var(--accent)');
      this.setInspCell(2, 'Endpoint A', `(${Math.round(wh.x1)}, ${Math.round(wh.y1)})`);
      this.setInspCell(3, 'Endpoint B', `(${Math.round(wh.x2)}, ${Math.round(wh.y2)})`);
      this.setInspCell(4, 'Stability', 'Bidirectional');
      this.setInspCell(5, 'Trigger Radius', '28 ly (>22% shortcut)');
      return;
    }

    if (sel.kind === 'debris') {
      const deb = await this.callbacks.getDebrisDetail(sel.index);
      if (reqSeq !== this.inspectorReqSeq || !this.selection) return;
      if (!deb) {
        this.selection = null;
        insp.style.display = 'none';
        return;
      }
      insp.style.display = 'flex';
      minWrap.style.display = 'flex';
      insp.style.borderLeftColor = '#c084fc';
      this.lastDebrisPos = { index: sel.index, x: deb.x, y: deb.y };
      const iron = Math.round(deb.iron);
      const bora = Math.round(deb.bora);
      const germ = Math.round(deb.germ);
      const total = iron + bora + germ;
      getEl('inspTitle').textContent = `✦ Salvage Debris #${sel.index + 1}`;
      this.setInspCell(0, 'Type', 'Battle Wreckage', '#c084fc');
      this.setInspCell(1, 'Total Salvage', `${total} kT`, 'var(--accent)');
      this.setInspCell(2, 'Position', `(${Math.round(deb.x)}, ${Math.round(deb.y)})`);
      this.setInspCell(3, 'Decay TTL', `${deb.ttl.toFixed(1)} yr`);
      const autoSalvage = this.lastConfig.scenarioModifiers?.autoSalvage !== false;
      this.setInspCell(4, 'Collection', autoSalvage ? 'Passing fleets & Freighters' : 'Salvage Freighters');
      this.setInspCell(5, 'Salvage Rate', `${Math.round(this.lastConfig.salvageRate * 100)}%`);

      const barMax = Math.max(25, total);
      getEl('barIron').style.width = `${Math.min(100, (iron / barMax) * 100)}%`;
      getEl('valIron').textContent = `${iron} kT`;
      getEl('barBora').style.width = `${Math.min(100, (bora / barMax) * 100)}%`;
      getEl('valBora').textContent = `${bora} kT`;
      getEl('barGerm').style.width = `${Math.min(100, (germ / barMax) * 100)}%`;
      getEl('valGerm').textContent = `${germ} kT`;

      const inbound = deb.inboundFleets ?? [];
      debrisInboundWrap.style.display = 'flex';
      getEl('inspDebrisInboundLabel').textContent = `✦ Inbound Fleets (${inbound.length})`;
      if (inbound.length === 0) {
        getEl('inspDebrisInboundTbody').innerHTML =
          '<tr><td colspan="3" style="color:var(--muted);text-align:center;">No fleets inbound</td></tr>';
      } else {
        getEl('inspDebrisInboundTbody').innerHTML = inbound
          .map((fl) => {
            const emp = fl.emp > 0 ? hud.empires[fl.emp - 1] : null;
            const empCol = emp?.color ?? '#94a3b8';
            const empName = emp ? emp.name : `Empire #${fl.emp}`;
            return `<tr data-fleet-id="${fl.id}" data-x="${fl.x}" data-y="${fl.y}" style="cursor:pointer;" title="Focus & inspect Fleet #${fl.id} (${empName})">
              <td style="color:${empCol};"><span class="dot" style="background:${empCol}"></span>F#${fl.id} ${empName}</td>
              <td>${Math.round(fl.cargoCap)} kT</td>
              <td style="color:var(--accent);font-weight:bold;">${Math.round(fl.distLy)} ly</td>
            </tr>`;
          })
          .join('');
      }

      const wrecks = deb.wrecks ?? [];
      const totalShips = wrecks.reduce((acc, w) => acc + w.count, 0);
      debrisHistWrap.style.display = 'flex';
      const arrow = this.debrisWrecksExpanded ? '▾' : '▸';
      getEl('inspWreckToggleLabel').textContent = `${arrow} Wreckage Manifest (${totalShips} ${totalShips === 1 ? 'ship' : 'ships'})`;
      const hint = getEl('btnToggleDebrisWrecks').querySelector('.insp-wreck-hint');
      if (hint) hint.textContent = this.debrisWrecksExpanded ? 'Hide' : 'Show';
      getEl('inspDebrisWrecksBody').style.display = this.debrisWrecksExpanded ? 'block' : 'none';

      if (wrecks.length === 0) {
        getEl('inspDebrisWrecksTbody').innerHTML =
          '<tr><td colspan="3" style="color:var(--muted);text-align:center;">No ship manifest recorded</td></tr>';
      } else {
        const sorted = [...wrecks].sort(
          (a, b) => b.count - a.count || a.emp - b.emp || a.shipType.localeCompare(b.shipType),
        );
        const classColors: Record<FleetClass, string> = {
          battleship: '#f87171',
          cruiser: '#93c5fd',
          bomber: '#34d399',
          freight: '#c084fc',
          col: '#fbbf24',
        };
        getEl('inspDebrisWrecksTbody').innerHTML = sorted
          .map((w) => {
            const emp = w.emp > 0 ? hud.empires[w.emp - 1] : null;
            const empName = emp ? `${emp.name}` : `Empire #${w.emp}`;
            const empCol = emp?.color ?? '#94a3b8';
            const clsLabel = FLEET_LABELS[w.shipType] ?? w.shipType;
            const clsCol = classColors[w.shipType] ?? '#cbd5e1';
            return `<tr>
              <td style="color:${empCol};"><span class="dot" style="background:${empCol}"></span>${empName}</td>
              <td style="color:${clsCol};font-weight:bold;">${clsLabel}</td>
              <td style="font-weight:bold;color:var(--text);">×${w.count}</td>
            </tr>`;
          })
          .join('');
      }
    }
  }

  private renderTechOverview(hud: HudSnapshot): void {
    const maxLv = this.meta.maxTechLevel || 26;
    getEl('techCardsContainer').innerHTML = hud.empires
      .map((emp) => {
        const rows = this.meta.techFields
          .map((tf) => {
            const lv = emp.techLv[tf.index] ?? 0;
            const pct = Math.min(100, (lv / maxLv) * 100);
            return `<div class="tech-row">
              <span style="width:28px;color:${tf.color};font-weight:bold;">${tf.key}</span>
              <div class="tech-bar"><div class="tech-fill" style="width:${pct}%;background:${tf.color};"></div></div>
              <span style="width:38px;text-align:right;">Lv ${lv.toFixed(1)}</span>
              <span style="width:28px;text-align:right;color:var(--muted);">${Math.round((emp.doctrine.techAlloc[tf.index] ?? 0) * 100)}%</span>
            </div>`;
          })
          .join('');
        const lo = emp.loadout;
        return `<div class="tech-card" style="border-top:2px solid ${emp.color}">
          <div class="tech-card-head">
            <span style="color:${emp.color}">${emp.name} <small style="color:var(--muted);">[${shortPrt(emp.prt)}]</small></span>
            <span style="color:var(--muted);font-family:monospace;">${lo.unlockedCount}/239</span>
          </div>
          ${rows}
          <div class="loadout-mini">
            <span>Eng: ${lo.engine}</span>
            <span>Wep: ${lo.weapon}</span>
            <span>Arm: ${lo.armor}</span>
            <span>Shd: ${lo.shield}</span>
            <span>Def: ${lo.defense}</span>
            <span>Gate: ${lo.stargate}</span>
            <span>Cru: ${lo.cruiserHull}</span>
            <span>Cap: ${lo.battleshipHull}</span>
            <span>Col Rng: ${Math.round(lo.rangeCol)}ly</span>
            <span>Cap Rng: ${Math.round(lo.rangeBattleship)}ly</span>
          </div>
        </div>`;
      })
      .join('');

    getEl('breakthroughsContainer').innerHTML = this.meta.breakthroughs
      .map((bp) => {
        const badges = hud.empires
          .map((emp) => {
            const has = (emp.perks & bp.bit) !== 0;
            return `<span title="${emp.name}" style="display:inline-block;width:9px;height:9px;margin-left:2px;border:1px solid ${emp.color};background:${has ? emp.color : 'transparent'};"></span>`;
          })
          .join('');
        return `<div class="bp-item">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <b>${bp.icon} ${bp.name}</b><div>${badges}</div>
          </div>
          <div class="bp-req">Requires: ${bp.reqTxt}</div>
          <div style="color:#94a3b8;margin-top:2px;">${bp.desc}</div>
        </div>`;
      })
      .join('');
  }

  private renderTechBrowser(hud: HudSnapshot): void {
    const q = getEl<HTMLInputElement>('techSearch').value.trim().toLowerCase();
    const cat = getEl<HTMLSelectElement>('techCatFilter').value;
    const status = getEl<HTMLSelectElement>('techStatusFilter').value;

    const filtered = this.catalog.entries.filter((entry) => {
      if (cat !== 'all' && entry.categoryLabel !== cat) return false;
      if (q && !entry.name.toLowerCase().includes(q) && !entry.statsSummary.toLowerCase().includes(q)) {
        return false;
      }
      const unlockedByAny = hud.empires.some((emp) => isTechUnlocked(emp.loadout.unlockedBits, entry.id));
      if (status === 'unlocked' && !unlockedByAny) return false;
      if (status === 'locked' && unlockedByAny) return false;
      return true;
    });

    getEl('techBrowserCount').textContent = `Showing ${filtered.length} of ${this.catalog.entries.length} craig-stars technologies`;

    getEl('techBrowserBody').innerHTML = filtered
      .map((entry) => {
        const reqStr = entry.reqLevels.join('/');
        const traits: string[] = [];
        if (entry.acquirable) traits.push('MT');
        if (entry.prtsRequired.length > 0) traits.push(entry.prtsRequired.map(shortPrt).join(','));
        if (entry.lrtsRequired !== 0) traits.push(this.formatLrtCodes(entry.lrtsRequired));
        const traitTxt = traits.length > 0 ? traits.join(' ') : 'All';

        const costTxt = `${entry.cost.ironium}/${entry.cost.boranium}/${entry.cost.germanium}/${entry.cost.resources}`;
        const dots = hud.empires
          .map((emp) => {
            const has = isTechUnlocked(emp.loadout.unlockedBits, entry.id);
            return `<span title="${emp.name}" style="display:inline-block;width:8px;height:8px;margin-left:2px;border:1px solid ${emp.color};background:${has ? emp.color : 'transparent'};"></span>`;
          })
          .join('');

        return `<tr>
          <td style="font-weight:600;color:#f8fafc;">${entry.name}</td>
          <td style="color:var(--muted);">${entry.categoryLabel}</td>
          <td style="text-align:center;">${reqStr}</td>
          <td style="color:var(--purple);">${traitTxt}</td>
          <td>${costTxt}</td>
          <td style="color:#94a3b8;text-align:left;">${entry.statsSummary}</td>
          <td>${dots}</td>
        </tr>`;
      })
      .join('');
  }

  private renderDNATable(hud: HudSnapshot): void {
    getEl('dnaGenInfo').textContent = `DNA Generation: #${hud.dnaGeneration}`;
    getEl('dnaTableBody').innerHTML = hud.empires
      .map((emp) => {
        const d = emp.doctrine;
        let topF = 0;
        for (let f = 1; f < 6; f++) {
          if ((d.techAlloc[f] ?? 0) > (d.techAlloc[topF] ?? 0)) topF = f;
        }
        const tf = this.meta.techFields[topF];
        return `<tr>
          <td style="color:${emp.color};font-weight:bold;">${emp.name}</td>
          <td style="color:var(--muted);">${shortPrt(emp.prt)}</td>
          <td>${Math.round(d.facShare * 100)}%</td>
          <td>${Math.round(d.shipShare * 100)}%</td>
          <td>${Math.round(d.techShare * 100)}%</td>
          <td style="color:#93c5fd;">${Math.round(d.cruiserShare * 100)}%</td>
          <td style="color:#60a5fa;">${Math.round(d.bshipShare * 100)}%</td>
          <td style="color:#34d399;">${Math.round(d.bomberShare * 100)}%</td>
          <td style="color:#c084fc;">${Math.round(d.interceptBias * 100)}%</td>
          <td style="color:${tf.color};font-weight:bold;">${tf.key} (${Math.round((d.techAlloc[topF] ?? 0) * 100)}%)</td>
          <td style="color:${emp.color};font-weight:bold;">${d.winRate}%</td>
          <td style="color:${emp.color};font-weight:bold;">${d.lastFit}</td>
        </tr>`;
      })
      .join('');
  }

  private async renderPowerChart(hud: HudSnapshot): Promise<void> {
    if (this.powerHistoryInFlight) return;
    this.powerHistoryInFlight = true;
    try {
      const canvas = getEl<HTMLCanvasElement>('powerCanvas');
      const colors = hud.empires.map((e) => e.color);
      const history = await this.callbacks.getPowerHistory();
      const maxVal = drawPowerChart(canvas, history, colors);
      getEl('maxResInfo').textContent = `Max: ${Math.round(maxVal)} Res/yr`;
    } finally {
      this.powerHistoryInFlight = false;
    }
  }

  private rerenderCurrentReportTab(scrollToTop: boolean): void {
    if (!this.lastHud) return;
    const hud = this.lastHud;
    const tab = this.activeReportTab;
    const scrollTopIfNeeded = () => {
      if (!scrollToTop) return;
      const wrapIds: Record<ReportTab, string> = {
        planets: 'repPlanetsWrap',
        fleets: 'repFleetsWrap',
        starbases: 'repStarbasesWrap',
        stargates: 'repStargatesWrap',
        wormholes: 'repWormholesWrap',
        debris: 'repDebrisWrap',
      };
      getEl(wrapIds[tab]).scrollTop = 0;
    };

    if (tab === 'wormholes') {
      this.renderWormholeTable(hud);
      scrollTopIfNeeded();
    } else if (this.lastReports) {
      this.renderActiveReportTab(hud, this.lastReports);
      scrollTopIfNeeded();
    } else {
      void this.callbacks.getReportsSnapshot().then((rep) => {
        this.lastReports = rep;
        this.renderActiveReportTab(hud, rep);
        scrollTopIfNeeded();
      });
    }
  }

  private paginateReportRows<T>(tab: ReportTab, rows: T[]): T[] {
    const total = rows.length;
    this.reportTotalRows = total;
    const pageSize = this.reportPageSize;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(0, Math.min(totalPages - 1, this.reportPage[tab]));
    this.reportPage[tab] = page;

    const start = page * pageSize;
    const end = Math.min(total, start + pageSize);
    getEl('repPagerInfo').textContent =
      total === 0 ? 'Showing 0 of 0' : `Showing ${start + 1}–${end} of ${total}`;
    getEl('repPagerPage').textContent = `${page + 1} / ${totalPages}`;
    getEl<HTMLButtonElement>('repPageFirst').disabled = page <= 0;
    getEl<HTMLButtonElement>('repPagePrev').disabled = page <= 0;
    getEl<HTMLButtonElement>('repPageNext').disabled = page >= totalPages - 1;
    getEl<HTMLButtonElement>('repPageLast').disabled = page >= totalPages - 1;

    return rows.slice(start, end);
  }

  private syncReportRowHighlight(): void {
    const sel = this.selection;
    const bodies = [
      'planetTableBody',
      'fleetTableBody',
      'starbaseTableBody',
      'stargateTableBody',
      'wormholeTableBody',
      'debrisTableBody',
    ];
    for (const id of bodies) {
      const tbody = document.getElementById(id);
      if (!tbody) continue;
      tbody.querySelectorAll<HTMLTableRowElement>('tr').forEach((tr) => {
        let match = false;
        if (sel?.kind === 'planet' && tr.dataset.planetIdx !== undefined) {
          match = Number(tr.dataset.planetIdx) === sel.index;
        } else if (sel?.kind === 'fleet' && tr.dataset.fleetId !== undefined) {
          match = Number(tr.dataset.fleetId) === sel.id;
        } else if (sel?.kind === 'wormhole' && tr.dataset.whIdx !== undefined) {
          match = Number(tr.dataset.whIdx) === sel.index;
        } else if (sel?.kind === 'debris' && tr.dataset.debrisIdx !== undefined) {
          match = Number(tr.dataset.debrisIdx) === sel.index;
        }
        tr.classList.toggle('rep-row-selected', match);
      });
    }
  }

  private renderActiveReportTab(hud: HudSnapshot, rep: ReportsSnapshot): void {
    switch (this.activeReportTab) {
      case 'planets':
        this.renderPlanetTable(hud, rep);
        break;
      case 'fleets':
        this.renderFleetTable(hud, rep);
        break;
      case 'starbases':
        this.renderStarbaseTable(hud, rep);
        break;
      case 'stargates':
        this.renderStargateTable(hud, rep);
        break;
      case 'wormholes':
        this.renderWormholeTable(hud);
        break;
      case 'debris':
        this.renderDebrisTable(rep);
        break;
    }
    this.syncReportRowHighlight();
  }

  private updateReportSortIndicators(onlyTab?: ReportTab): void {
    const selector = onlyTab
      ? `table[data-sort-table="${onlyTab}"] th[data-sort]`
      : 'table[data-sort-table] th[data-sort]';
    document.querySelectorAll<HTMLTableCellElement>(selector).forEach((th) => {
      const table = th.closest('table[data-sort-table]') as HTMLTableElement | null;
      const tab = table?.dataset.sortTable as ReportTab | undefined;
      if (!tab) return;
      const state = this.reportSort[tab];
      const active = th.dataset.sort === state.key;
      th.classList.toggle('sort-asc', active && state.asc);
      th.classList.toggle('sort-desc', active && !state.asc);
    });
  }

  private renderPlanetTable(hud: HudSnapshot, rep: ReportsSnapshot): void {
    const n = rep.planets.length;
    getEl('repBtnPlanets').textContent = `Planets (${n})`;
    const rows = rep.planets.map((pl, idx) => ({
      idx,
      id: pl.id,
      x: pl.x,
      y: pl.y,
      owner: pl.owner,
      gate: pl.hasGate ? 1 : 0,
      hab: Math.round(pl.hab * 100),
      pop: Math.round(pl.pop),
      fac: Math.round(pl.factories),
      actF: Math.round(pl.actFac),
      maxB: Math.round(pl.maxBuildings),
      iron: Math.round(pl.ironSurf),
      ironC: Math.round(pl.ironCrust),
      bora: Math.round(pl.boraSurf),
      boraC: Math.round(pl.boraCrust),
      germ: Math.round(pl.germSurf),
      germC: Math.round(pl.germCrust),
      res: Math.round(pl.res),
      def: Math.round(pl.defense),
    }));

    const { key, asc } = this.reportSort.planets;
    rows.sort((a, b) => (asc ? a[key] - b[key] : b[key] - a[key]));
    const visibleRows = this.paginateReportRows('planets', rows);
    getEl('planetTableBody').innerHTML = visibleRows
      .map((r) => {
        const col = r.owner > 0 ? (hud.empires[r.owner - 1]?.color ?? '#94a3b8') : '#475569';
        return `<tr data-planet-idx="${r.idx}" data-x="${r.x}" data-y="${r.y}">
          <td>#${r.id}</td>
          <td><span class="dot" style="background:${col}"></span></td>
          <td style="color:#22d3ee;text-align:center;">${r.gate ? '🌀' : ''}</td>
          <td>${r.hab}%</td>
          <td>${r.pop}k</td>
          <td>${r.actF}/${r.maxB}</td>
          <td class="c-iron">${r.iron} <span style="color:#64748b">(${r.ironC})</span></td>
          <td class="c-bora">${r.bora} <span style="color:#64748b">(${r.boraC})</span></td>
          <td class="c-germ">${r.germ} <span style="color:#64748b">(${r.germC})</span></td>
          <td style="color:#38bdf8;font-weight:bold;">${r.res}</td>
          <td>${r.def}</td>
        </tr>`;
      })
      .join('');
  }

  private renderFleetTable(hud: HudSnapshot, rep: ReportsSnapshot): void {
    getEl('repBtnFleets').textContent = `Fleets (${rep.fleets.length})`;
    const minLetters = ['I', 'B', 'G'];
    const minCols = ['#60a5fa', '#34d399', '#fbbf24'];

    const filteredFleets = rep.fleets.filter((fl) => {
      if (this.fleetReportFilter === 'flight') return !fl.orbiting;
      if (this.fleetReportFilter === 'orbiting') return Boolean(fl.orbiting);
      return true;
    });

    const rows = filteredFleets.map((fl) => {
      const target = rep.planets[fl.target];
      const dist = fl.orbiting
        ? 0
        : fl.salvageMode === 1
          ? Math.hypot(fl.steerX - fl.x, fl.steerY - fl.y)
          : target
            ? Math.hypot(target.x - fl.x, target.y - fl.y)
            : 0;
      const eta = dist / this.lastConfig.fleetSpeed;
      const label = fl.orbiting
        ? `🛰 ${FLEET_LABELS[fl.type]} (Orbit)`
        : fl.type === 'freight'
          ? fl.salvageMode === 1
            ? '✦ Salvage → Wreck'
            : fl.salvageMode === 2
              ? '✦ Salvage ↩ Home'
              : `■ Transport (${minLetters[fl.minType] ?? 'I'})`
          : fl.type === 'col'
            ? target && target.owner === fl.emp
              ? '● Reinforce'
              : '● Colonize'
            : fl.type === 'bomber'
              ? `★ Bombard${fl.usedWh ? ' ⚡' : ''}`
              : `${FLEET_LABELS[fl.type]} · ${fl.hunting ? 'Intercept 🎯' : 'Assault'}${fl.usedWh ? ' ⚡' : ''}`;
      const cargoVal =
        fl.type === 'freight' && fl.salvageMode
          ? (fl.cargoIron ?? 0) + (fl.cargoBora ?? 0) + (fl.cargoGerm ?? 0)
          : fl.type === 'freight' && fl.orbiting
            ? 0
            : fl.power;
      return { fl, dist, eta, label, cargoVal };
    });

    const { key, asc } = this.reportSort.fleets;
    const dir = asc ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      switch (key) {
        case 'id':
          cmp = a.fl.id - b.fl.id;
          break;
        case 'emp':
          cmp = a.fl.emp - b.fl.emp;
          break;
        case 'label':
          cmp = a.label.localeCompare(b.label);
          break;
        case 'route':
          cmp = a.fl.from - b.fl.from || a.fl.target - b.fl.target;
          break;
        case 'power':
          cmp = a.cargoVal - b.cargoVal;
          break;
        case 'dist':
          cmp = a.dist - b.dist;
          break;
        case 'eta':
          cmp = a.eta - b.eta;
          break;
      }
      return (cmp || a.fl.id - b.fl.id) * dir;
    });

    const slice = this.paginateReportRows('fleets', rows);
    getEl('fleetTableBody').innerHTML = slice
      .map(({ fl, dist, eta, label, cargoVal }) => {
        const empCol = hud.empires[fl.emp - 1]?.color ?? '#94a3b8';
        const col =
          fl.type === 'freight'
            ? fl.salvageMode
              ? '#c084fc'
              : minCols[fl.minType] ?? '#60a5fa'
            : fl.type === 'bomber'
              ? '#34d399'
              : fl.type === 'battleship'
                ? '#f87171'
                : '#93c5fd';
        const hpPct = fl.maxPower > 0 ? Math.round((fl.power / fl.maxPower) * 100) : 0;
        const routeTxt = fl.orbiting
          ? `Orbit #${fl.target + 1}`
          : fl.salvageMode === 1
            ? `#${fl.from + 1}→(${Math.round(fl.steerX)},${Math.round(fl.steerY)})`
            : fl.salvageMode === 2
              ? `Wreck→#${fl.target + 1}`
              : `#${fl.from + 1}→#${fl.target + 1}`;
        const powerTxt =
          fl.type === 'freight' && (fl.salvageMode || fl.orbiting)
            ? `${Math.round(cargoVal)}/${Math.round(fl.maxPower)} kT`
            : fl.type === 'freight'
              ? `${Math.round(fl.power)} kT`
              : `${Math.round(fl.power)} (${hpPct}%)`;
        return `<tr data-fleet-id="${fl.id}" data-from-idx="${fl.from}" data-target-idx="${fl.target}" data-orbiting="${fl.orbiting ? '1' : '0'}">
          <td>F${fl.id}</td>
          <td><span class="dot" style="background:${empCol}"></span></td>
          <td style="color:${col};font-weight:bold;">${label}</td>
          <td class="fleet-route-cell" data-route-focus="1" title="Focus route on galaxy map">${routeTxt}</td>
          <td>${powerTxt}</td>
          <td>${fl.orbiting ? '—' : `${Math.round(dist)}ly`}</td>
          <td>${fl.orbiting ? 'Docked' : `${eta.toFixed(1)}yr`}</td>
        </tr>`;
      })
      .join('');
  }

  private renderStarbaseTable(hud: HudSnapshot, rep: ReportsSnapshot): void {
    const dockMults = [0.75, 1.0, 1.25, 1.45, 1.65, 1.9];
    const bases: {
      idx: number;
      pl: PlanetView;
      tier: number;
      hp: number;
      maxHp: number;
      dock: number;
      orbiting: number;
    }[] = [];
    for (let i = 0; i < rep.planets.length; i++) {
      const pl = rep.planets[i];
      const tier = pl.starbaseTier ?? 0;
      if (tier > 0) {
        bases.push({
          idx: i,
          pl,
          tier,
          hp: Math.round(pl.starbaseHp ?? 0),
          maxHp: Math.max(1, Math.round(pl.starbaseMaxHp ?? 1)),
          dock: dockMults[tier] ?? 1.0,
          orbiting: pl.orbitingFleets ?? 0,
        });
      }
    }

    const { key, asc } = this.reportSort.starbases;
    const dir = asc ? 1 : -1;
    bases.sort((a, b) => {
      let cmp = 0;
      switch (key) {
        case 'id':
          cmp = a.pl.id - b.pl.id;
          break;
        case 'owner':
          cmp = a.pl.owner - b.pl.owner;
          break;
        case 'tier':
          cmp = a.tier - b.tier || a.hp - b.hp;
          break;
        case 'hp':
          cmp = a.hp - b.hp;
          break;
        case 'dock':
          cmp = a.dock - b.dock;
          break;
        case 'orbiting':
          cmp = a.orbiting - b.orbiting;
          break;
      }
      return (cmp || a.pl.id - b.pl.id) * dir;
    });

    const slice = this.paginateReportRows('starbases', bases);
    getEl('starbaseTableBody').innerHTML = slice
      .map(({ idx, pl, tier, hp, maxHp, dock, orbiting }) => {
        const emp = pl.owner > 0 ? hud.empires[pl.owner - 1] : null;
        const col = emp?.color ?? '#94a3b8';
        const pct = Math.round((hp / maxHp) * 100);
        const tierCol =
          tier >= 5
            ? '#f87171'
            : tier >= 4
              ? '#c084fc'
              : tier >= 3
                ? '#38bdf8'
                : tier >= 2
                  ? '#34d399'
                  : '#cbd5e1';
        return `<tr data-planet-idx="${idx}" data-x="${pl.x}" data-y="${pl.y}">
          <td class="fleet-route-cell" title="Focus Starbase on map">🛡 #${pl.id}</td>
          <td><span class="dot" style="background:${col}"></span></td>
          <td style="color:${tierCol};font-weight:bold;">${pl.starbaseName ?? 'Starbase'}</td>
          <td>${hp}/${maxHp} (${pct}%)</td>
          <td style="color:var(--accent);">×${dock.toFixed(2)}</td>
          <td>${orbiting > 0 ? `🛰 ${orbiting}` : '—'}</td>
          <td style="color:var(--muted);">(${Math.round(pl.x)}, ${Math.round(pl.y)})</td>
        </tr>`;
      })
      .join('');
  }

  private renderStargateTable(hud: HudSnapshot, rep: ReportsSnapshot): void {
    const gates: { idx: number; pl: PlanetView; gateTech: string }[] = [];
    for (let i = 0; i < rep.planets.length; i++) {
      const pl = rep.planets[i];
      if (pl.hasGate) {
        const emp = pl.owner > 0 ? hud.empires[pl.owner - 1] : null;
        gates.push({ idx: i, pl, gateTech: emp?.loadout.stargate ?? 'Stargate' });
      }
    }

    const { key, asc } = this.reportSort.stargates;
    const dir = asc ? 1 : -1;
    gates.sort((a, b) => {
      let cmp = 0;
      switch (key) {
        case 'id':
          cmp = a.pl.id - b.pl.id;
          break;
        case 'owner':
          cmp = a.pl.owner - b.pl.owner;
          break;
        case 'tech':
          cmp = a.gateTech.localeCompare(b.gateTech);
          break;
        case 'def':
          cmp = a.pl.defense - b.pl.defense;
          break;
        case 'res':
          cmp = a.pl.res - b.pl.res;
          break;
      }
      return (cmp || a.pl.id - b.pl.id) * dir;
    });

    const slice = this.paginateReportRows('stargates', gates);
    getEl('stargateTableBody').innerHTML = slice
      .map(({ idx, pl, gateTech }) => {
        const emp = pl.owner > 0 ? hud.empires[pl.owner - 1] : null;
        const col = emp?.color ?? '#94a3b8';
        return `<tr data-planet-idx="${idx}" data-x="${pl.x}" data-y="${pl.y}">
          <td class="fleet-route-cell" title="Focus Stargate on map">🌀 #${pl.id}</td>
          <td><span class="dot" style="background:${col}"></span></td>
          <td style="color:#22d3ee;">${gateTech}</td>
          <td>${Math.round(pl.defense)}</td>
          <td style="color:#38bdf8;font-weight:bold;">${Math.round(pl.res)}</td>
          <td style="color:var(--muted);">(${Math.round(pl.x)}, ${Math.round(pl.y)})</td>
        </tr>`;
      })
      .join('');
  }

  private renderWormholeTable(hud: HudSnapshot): void {
    const rows = hud.wormholes.map((wh, idx) => ({
      wh,
      idx,
      span: Math.round(Math.hypot(wh.x2 - wh.x1, wh.y2 - wh.y1)),
    }));
    const { key, asc } = this.reportSort.wormholes;
    const dir = asc ? 1 : -1;
    rows.sort((a, b) => {
      const cmp = key === 'span' ? a.span - b.span : a.idx - b.idx;
      return (cmp || a.idx - b.idx) * dir;
    });

    const slice = this.paginateReportRows('wormholes', rows);
    getEl('wormholeTableBody').innerHTML = slice
      .map(({ wh, idx, span }) => {
        return `<tr data-wh-idx="${idx}">
          <td style="color:#e879f9;font-weight:bold;">WH#${idx + 1}</td>
          <td class="fleet-route-cell" data-wh-end="a" title="Focus Endpoint A">(${Math.round(wh.x1)}, ${Math.round(wh.y1)})</td>
          <td class="fleet-route-cell" data-wh-end="b" title="Focus Endpoint B">(${Math.round(wh.x2)}, ${Math.round(wh.y2)})</td>
          <td style="color:var(--accent);">${span} ly</td>
          <td class="fleet-route-cell" title="Frame both endpoints">Frame Pair</td>
        </tr>`;
      })
      .join('');
  }

  private renderDebrisTable(rep: ReportsSnapshot): void {
    const rows = rep.debrisFields.map((deb, idx) => {
      const iron = Math.round(deb.iron);
      const bora = Math.round(deb.bora);
      const germ = Math.round(deb.germ);
      return { idx, deb, iron, bora, germ, total: iron + bora + germ };
    });

    const { key, asc } = this.reportSort.debris;
    const dir = asc ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      switch (key) {
        case 'id':
          cmp = a.idx - b.idx;
          break;
        case 'total':
          cmp = a.total - b.total;
          break;
        case 'iron':
          cmp = a.iron - b.iron;
          break;
        case 'bora':
          cmp = a.bora - b.bora;
          break;
        case 'germ':
          cmp = a.germ - b.germ;
          break;
        case 'ttl':
          cmp = a.deb.ttl - b.deb.ttl;
          break;
      }
      return (cmp || a.idx - b.idx) * dir;
    });

    const slice = this.paginateReportRows('debris', rows);
    getEl('debrisTableBody').innerHTML = slice
      .map(({ idx, deb, iron, bora, germ, total }) => {
        return `<tr data-debris-idx="${idx}" data-x="${deb.x}" data-y="${deb.y}">
          <td class="fleet-route-cell" title="Focus Debris field on map">✦ D#${idx + 1}</td>
          <td style="color:#c084fc;font-weight:bold;">${total} kT</td>
          <td class="c-iron">${iron}</td>
          <td class="c-bora">${bora}</td>
          <td class="c-germ">${germ}</td>
          <td>${deb.ttl.toFixed(1)} yr</td>
          <td style="color:var(--muted);">(${Math.round(deb.x)}, ${Math.round(deb.y)})</td>
        </tr>`;
      })
      .join('');
  }

  private arenaFeedCount = 0;
  private prevArenaMatchId: string | null = null;
  private prevMatchStatus: import('./types').ArenaMatchStatus | null = null;
  private activeLobbySummary: ArenaMatchSummary | null = null;
  private lobbyTimerId: number | null = null;
  private configuredMcpSeatCount: number | null = null;
  private userEditedAgentSeats = false;

  private applyDefaultAgentSeatCount(count: number): void {
    const raceCountSel = document.getElementById('arenaNewRaceCount') as HTMLSelectElement | null;
    const raceCount = Math.max(2, Math.min(6, Number(raceCountSel?.value ?? 6) || 6));
    const agentCountSel = document.getElementById('arenaNewAgentCount') as HTMLSelectElement | null;
    const seatCheckboxes = Array.from(
      document.querySelectorAll<HTMLInputElement>('#arenaNewSeatsGrid input[type="checkbox"]'),
    );
    const maxSeats = Math.min(raceCount, seatCheckboxes.length || 6);
    const clamped = Math.max(0, Math.min(maxSeats, count));
    if (agentCountSel) {
      agentCountSel.value = String(clamped);
    }
    seatCheckboxes.forEach((cb, idx) => {
      cb.checked = idx < clamped;
    });
  }

  private syncArenaRaceCountUi(): void {
    const raceCountSel = document.getElementById('arenaNewRaceCount') as HTMLSelectElement | null;
    const agentCountSel = document.getElementById('arenaNewAgentCount') as HTMLSelectElement | null;
    const seatRows = Array.from(
      document.querySelectorAll<HTMLElement>('#arenaNewSeatsGrid .arena-seat-row'),
    );
    const seatCheckboxes = Array.from(
      document.querySelectorAll<HTMLInputElement>('#arenaNewSeatsGrid input[type="checkbox"]'),
    );
    const seatRaceSelects = Array.from(
      document.querySelectorAll<HTMLSelectElement>('#arenaNewSeatsGrid .arena-seat-race'),
    );
    const availRaces = this.allAvailableRaces();
    seatRaceSelects.forEach((sel, idx) => {
      const prev = sel.value;
      sel.innerHTML = availRaces
        .map((r) => `<option value="${r.id}">${r.name} (${r.prt.replace('PRT_', '')})</option>`)
        .join('');
      if (prev && availRaces.some((r) => r.id === prev)) {
        sel.value = prev;
      } else if (availRaces[idx]) {
        sel.value = availRaces[idx].id;
      }
    });
    const raceCount = Math.max(2, Math.min(6, Number(raceCountSel?.value ?? 6) || 6));

    seatRows.forEach((row, idx) => {
      row.style.display = idx < raceCount ? 'flex' : 'none';
    });
    seatCheckboxes.forEach((cb, idx) => {
      if (idx >= raceCount) {
        cb.checked = false;
      }
    });

    if (agentCountSel) {
      const prevVal = Number(agentCountSel.value ?? 1);
      const nextVal = Math.max(0, Math.min(raceCount, Number.isFinite(prevVal) ? prevVal : 1));
      agentCountSel.innerHTML = Array.from({ length: raceCount + 1 }, (_, n) => {
        const bots = raceCount - n;
        const label =
          n === 0
            ? `0 (All ${raceCount} Bots — Instant Start)`
            : n === raceCount
              ? `${n} Agents (All Seats)`
              : `${n} ${n === 1 ? 'Agent' : 'Agents'} + ${bots} ${bots === 1 ? 'Bot' : 'Bots'}`;
        return `<option value="${n}">${label}</option>`;
      }).join('');
      agentCountSel.value = String(nextVal);
      if (!this.userEditedAgentSeats && this.configuredMcpSeatCount !== null && this.configuredMcpSeatCount > 0) {
        this.applyDefaultAgentSeatCount(this.configuredMcpSeatCount);
      } else {
        seatCheckboxes.forEach((cb, idx) => {
          cb.checked = idx < nextVal;
        });
      }
    }
  }

  private bindArenaEvents(): void {
    const btnLocal = document.getElementById('btnModeLocal');
    const btnRemote = document.getElementById('btnModeRemote');
    const serverInput = document.getElementById('arenaServerInput') as HTMLInputElement | null;
    const matchSelect = document.getElementById('arenaMatchSelect') as HTMLSelectElement | null;
    const btnRefresh = document.getElementById('btnArenaRefresh');
    const btnConnect = document.getElementById('btnArenaConnect');
    const btnDelete = document.getElementById('btnArenaDelete');
    const btnExecToggle = document.getElementById('btnArenaExecToggle');
    const btnNewMatch = document.getElementById('btnArenaNewMatch');
    const btnToggleFeed = document.getElementById('btnToggleArenaFeed');
    const feedPanel = document.getElementById('arenaFeedPanel');

    btnLocal?.addEventListener('click', () => {
      this.callbacks.onTransportModeChange?.('local');
    });
    btnRemote?.addEventListener('click', () => {
      this.callbacks.onTransportModeChange?.('remote');
    });
    btnRefresh?.addEventListener('click', () => {
      this.callbacks.onArenaRefreshMatches?.(serverInput?.value ?? 'http://localhost:8080');
    });
    serverInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.callbacks.onArenaRefreshMatches?.(serverInput.value);
      }
    });
    serverInput?.addEventListener('change', () => {
      this.callbacks.onArenaRefreshMatches?.(serverInput.value);
    });
    matchSelect?.addEventListener('change', () => {
      const srv = serverInput?.value ?? 'http://localhost:8080';
      const mid = matchSelect.value;
      if (mid) {
        this.callbacks.onArenaConnect?.(srv, mid);
      }
    });
    btnConnect?.addEventListener('click', () => {
      const srv = serverInput?.value ?? 'http://localhost:8080';
      const mid = matchSelect?.value ?? '';
      if (mid) {
        this.callbacks.onArenaConnect?.(srv, mid);
      } else {
        this.callbacks.onArenaRefreshMatches?.(srv);
      }
    });
    btnDelete?.addEventListener('click', () => {
      const srv = serverInput?.value ?? 'http://localhost:8080';
      const mid = matchSelect?.value ?? '';
      if (mid) {
        this.callbacks.onArenaDeleteMatch?.(srv, mid);
      }
    });
    document.getElementById('btnArenaAbort')?.addEventListener('click', () => {
      const srv = serverInput?.value ?? 'http://localhost:8080';
      const mid = matchSelect?.value ?? '';
      if (mid && window.confirm(`Abort match ${mid}? It ends immediately with no winner.`)) {
        this.callbacks.onArenaAbortMatch?.(srv, mid);
      }
    });
    btnExecToggle?.addEventListener('click', () => {
      this.callbacks.onArenaToggleExecMode?.();
    });
    btnNewMatch?.addEventListener('click', () => {
      this.openArenaCreateDrawer();
    });
    btnToggleFeed?.addEventListener('click', () => {
      if (!feedPanel || !btnToggleFeed) return;
      const collapsed = feedPanel.classList.toggle('collapsed');
      btnToggleFeed.textContent = collapsed ? '▸ Show' : '▾ Hide';
    });

    const dipSection = document.getElementById('diplomacyMatrixSection');
    const btnToggleDip = document.getElementById('btnToggleDipMatrix');
    const dipAliveCb = document.getElementById('diplomacyAliveOnly') as HTMLInputElement | null;
    btnToggleDip?.addEventListener('click', () => {
      if (!dipSection || !btnToggleDip) return;
      const collapsed = dipSection.classList.toggle('collapsed');
      btnToggleDip.textContent = collapsed ? '▸' : '▾';
    });
    dipAliveCb?.addEventListener('change', () => {
      this.dipMatrixAliveOnly = dipAliveCb.checked;
      this.lastDipMatrixSig = '';
      this.renderDiplomacyMatrix(this.latestHud);
    });

    const scenSel = document.getElementById('arenaNewScenario') as HTMLSelectElement | null;
    const renderArenaScenario = (scenId: string) => {
      const scen = getScenarioById(scenId);
      const desc = document.getElementById('arenaScenarioDesc');
      const badges = document.getElementById('arenaScenarioBadges');
      if (desc) desc.textContent = scen.description;
      if (badges) {
        badges.innerHTML = scen.highlights
          .map((h) => `<span class="scenario-chip">${h}</span>`)
          .join('');
      }
      const sizeSel = document.getElementById('arenaNewSize') as HTMLSelectElement | null;
      const shapeSel = document.getElementById('arenaNewShape') as HTMLSelectElement | null;
      if (sizeSel) {
        if (scen.locks.galaxySize) sizeSel.value = scen.locks.galaxySize;
        else if (scen.defaults.galaxySize) sizeSel.value = scen.defaults.galaxySize;
      }
      if (shapeSel) {
        if (scen.locks.galaxyShape) shapeSel.value = scen.locks.galaxyShape;
        else if (scen.defaults.galaxyShape) shapeSel.value = scen.defaults.galaxyShape;
      }
    };
    if (scenSel) {
      scenSel.innerHTML = SCENARIOS.map(
        (s) => `<option value="${s.id}">${s.name}</option>`,
      ).join('');
      scenSel.value = 'standard';
      renderArenaScenario('standard');
      scenSel.addEventListener('change', () => renderArenaScenario(scenSel.value));
    }

    const ticksSlider = document.getElementById('arenaNewTicksPerEpoch') as HTMLInputElement | null;
    const ticksVal = document.getElementById('v_arenaTicksPerEpoch');
    ticksSlider?.addEventListener('input', () => {
      if (ticksVal) ticksVal.textContent = ticksSlider.value;
    });

    const execModeSel = document.getElementById('arenaNewExecMode') as HTMLSelectElement | null;
    const timeoutSlider = document.getElementById('arenaNewTimeoutSec') as HTMLInputElement | null;
    const timeoutVal = document.getElementById('v_arenaTimeoutSec');
    const updateTimeoutLabel = () => {
      if (!timeoutSlider || !timeoutVal) return;
      const sec = Number(timeoutSlider.value);
      timeoutVal.textContent = sec === 0 ? '∞ (No timeout)' : `${sec}s`;
    };
    timeoutSlider?.addEventListener('input', updateTimeoutLabel);
    execModeSel?.addEventListener('change', () => {
      if (execModeSel.value === 'lockstepEpoch' && timeoutSlider) {
        timeoutSlider.value = '0';
        updateTimeoutLabel();
      }
    });

    const raceCountSel = document.getElementById('arenaNewRaceCount') as HTMLSelectElement | null;
    raceCountSel?.addEventListener('change', () => {
      this.syncArenaRaceCountUi();
    });
    this.syncArenaRaceCountUi();

    const agentCountSel = document.getElementById('arenaNewAgentCount') as HTMLSelectElement | null;
    const seatCheckboxes = Array.from(
      document.querySelectorAll<HTMLInputElement>('#arenaNewSeatsGrid input[type="checkbox"]'),
    );
    agentCountSel?.addEventListener('change', () => {
      this.userEditedAgentSeats = true;
      const cnt = Math.max(0, Math.min(seatCheckboxes.length, Number(agentCountSel.value) || 0));
      seatCheckboxes.forEach((cb, idx) => {
        cb.checked = idx < cnt;
      });
    });
    seatCheckboxes.forEach((cb) => {
      cb.addEventListener('change', () => {
        this.userEditedAgentSeats = true;
        if (!agentCountSel) return;
        const checkedCount = seatCheckboxes.filter((c) => c.checked).length;
        agentCountSel.value = String(checkedCount);
      });
    });

    const btnForceStart = document.getElementById('btnArenaForceStart') as HTMLButtonElement | null;
    btnForceStart?.addEventListener('click', () => {
      const srv = serverInput?.value ?? 'http://localhost:8080';
      const mid = this.activeLobbySummary?.matchId ?? matchSelect?.value ?? '';
      if (mid) {
        this.callbacks.onArenaForceStart?.(srv, mid);
      }
    });

    const btnLaunch = document.getElementById('btnArenaLaunchMatch') as HTMLButtonElement | null;
    btnLaunch?.addEventListener('click', async () => {
      btnLaunch.blur();
      const srv = serverInput?.value ?? 'http://localhost:8080';
      const scen = getScenarioById(scenSel?.value ?? 'standard');
      const size = (document.getElementById('arenaNewSize') as HTMLSelectElement | null)?.value ?? 'small';
      const shape = (document.getElementById('arenaNewShape') as HTMLSelectElement | null)?.value ?? 'spiral';
      const executionMode =
        execModeSel?.value === 'lockstepEpoch' ? 'lockstepEpoch' : 'realtimeAsync';
      const seedRaw = (document.getElementById('arenaNewSeed') as HTMLInputElement | null)?.value.trim() ?? '';
      const seed = seedRaw !== '' ? Number(seedRaw) : undefined;
      const ticksPerEpoch = Number(ticksSlider?.value ?? 20);
      const epochTimeoutMs = Number(timeoutSlider?.value ?? 20) * 1000;
      const speedSel = Number((document.getElementById('arenaNewSpeed') as HTMLSelectElement | null)?.value ?? 1);
      const lobbyTimeoutRaw = Number(
        (document.getElementById('arenaNewLobbyTimeout') as HTMLInputElement | null)?.value ?? 60,
      );
      const lobbyTimeoutSec = Number.isFinite(lobbyTimeoutRaw)
        ? Math.max(0, Math.min(600, Math.floor(lobbyTimeoutRaw)))
        : 60;
      const debugAudit = (document.getElementById('arenaNewDebugAudit') as HTMLInputElement | null)?.checked ?? true;

      const simConfig: SimConfig = {
        ...this.lastConfig,
        galaxySize: size as SimConfig['galaxySize'],
        galaxyShape: shape as SimConfig['galaxyShape'],
        wormholePairs:
          scen.locks.wormholePairs ?? scen.defaults.wormholePairs ?? this.lastConfig.wormholePairs,
        crustRichness:
          scen.locks.crustRichness ?? scen.defaults.crustRichness ?? this.lastConfig.crustRichness,
        gateCost: scen.locks.gateCost ?? scen.defaults.gateCost ?? this.lastConfig.gateCost,
        interceptRad:
          scen.locks.interceptRad ?? scen.defaults.interceptRad ?? this.lastConfig.interceptRad,
        salvageRate:
          scen.locks.salvageRate !== undefined
            ? scen.locks.salvageRate / 100
            : scen.defaults.salvageRate !== undefined
              ? scen.defaults.salvageRate / 100
              : this.lastConfig.salvageRate,
        aggroBias:
          scen.locks.aggroBias !== undefined
            ? scen.locks.aggroBias / 100
            : scen.defaults.aggroBias !== undefined
              ? scen.defaults.aggroBias / 100
              : this.lastConfig.aggroBias,
        sprawlPenalty:
          scen.locks.sprawlPenalty !== undefined
            ? scen.locks.sprawlPenalty / 100
            : scen.defaults.sprawlPenalty !== undefined
              ? scen.defaults.sprawlPenalty / 100
              : this.lastConfig.sprawlPenalty,
        scenarioModifiers: scen.modifiers,
      };

      const raceCountRaw = Number(
        (document.getElementById('arenaNewRaceCount') as HTMLSelectElement | null)?.value ?? 6,
      );
      const raceCount = Math.max(2, Math.min(6, Number.isFinite(raceCountRaw) ? raceCountRaw : 6));
      const availRaces = this.allAvailableRaces();
      const seatRaceSelects = Array.from(
        document.querySelectorAll<HTMLSelectElement>('#arenaNewSeatsGrid .arena-seat-race'),
      );
      const selectedRaces: RaceDef[] = [];
      for (let i = 0; i < raceCount; i++) {
        const rid = seatRaceSelects[i]?.value;
        const found = availRaces.find((r) => r.id === rid) ?? this.catalog.classicRaces[i];
        if (found) selectedRaces.push(found);
      }
      const races = selectedRaces.length >= 2 ? selectedRaces : undefined;

      const agentSeats: number[] = [];
      document
        .querySelectorAll<HTMLInputElement>('#arenaNewSeatsGrid input[type="checkbox"]:checked')
        .forEach((cb) => {
          const seat = Number(cb.value);
          if (Number.isInteger(seat) && seat < raceCount) agentSeats.push(seat);
        });

      const startPaused = speedSel <= 0;
      const speedMult = speedSel > 0 ? speedSel : 1.0;

      const statusEl = document.getElementById('arenaNewStatus');
      if (statusEl) statusEl.textContent = 'Creating Arena match...';
      btnLaunch.disabled = true;

      try {
        const res = await this.callbacks.onArenaCreateMatch?.(
          srv,
          {
            seed,
            scenarioName: scen.name,
            simConfig,
            scenarioModifiers: scen.modifiers,
            galaxySize: size,
            galaxyShape: shape,
            executionMode,
            speedMult,
            ticksPerEpoch,
            epochTimeoutMs,
            agentSeats,
            openAgentSeats: agentSeats,
            lobbyTimeoutSec,
            debugAudit,
            startPaused,
            races,
          },
          speedSel,
        );
        if (res) {
          this.showArenaCreatedMatch(srv, res);
          if (statusEl) {
            if (res.status === 'WaitingForAgents' && res.lobbyTimeoutSec && res.lobbyTimeoutSec > 0) {
              statusEl.textContent = `✓ Match ${res.matchId} in Lobby (${res.joinedAgentCount ?? 0}/${res.requiredAgentCount ?? res.agentSeats.length} joined, auto-start in ${res.lobbyRemainingSec ?? res.lobbyTimeoutSec}s).`;
            } else if (startPaused) {
              statusEl.textContent =
                res.agentSeats.length > 0
                  ? `✓ Match ${res.matchId} created (⏸ Paused at 2400.0). Connect agents below, then press 1x / Space.`
                  : `✓ Match ${res.matchId} created (⏸ Paused at 2400.0). Press 1x / Space when ready.`;
            } else {
              statusEl.textContent =
                res.agentSeats.length > 0
                  ? `✓ Match ${res.matchId} created & connected! Copy agent CLI commands below.`
                  : `✓ Autonomous match ${res.matchId} live!`;
            }
          }
          if (res.agentSeats.length === 0 && !startPaused) {
            this.closeAllDrawers();
          }
        }
      } catch (err) {
        if (statusEl) {
          statusEl.textContent = `✗ Failed: ${err instanceof Error ? err.message : 'network error'}`;
        }
      } finally {
        btnLaunch.disabled = false;
      }
    });
  }

  private openArenaCreateDrawer(): void {
    const drawer = document.getElementById('drawerArenaNew');
    if (!drawer) return;
    this.closeAllDrawers();
    // Pre-fill size/shape from current config
    const sizeSel = document.getElementById('arenaNewSize') as HTMLSelectElement | null;
    const shapeSel = document.getElementById('arenaNewShape') as HTMLSelectElement | null;
    if (sizeSel) {
      sizeSel.value = this.lastConfig.galaxySize;
    }
    if (shapeSel) {
      shapeSel.value = this.lastConfig.galaxyShape;
    }
    // Reset Agent Seats default to match configured MCP seat count (when > 0)
    this.userEditedAgentSeats = false;
    if (this.configuredMcpSeatCount !== null && this.configuredMcpSeatCount > 0) {
      this.applyDefaultAgentSeatCount(this.configuredMcpSeatCount);
    }
    // Hide stale match tokens from previous match creations so the user never copies an old match ID
    const createdBox = document.getElementById('arenaCreatedBox');
    if (createdBox) createdBox.style.display = 'none';
    const statusEl = document.getElementById('arenaNewStatus');
    if (statusEl) statusEl.textContent = '';
    drawer.classList.add('open');
  }

  private showArenaCreatedMatch(serverUrl: string, res: CreateArenaMatchResponse): void {
    const box = document.getElementById('arenaCreatedBox');
    const title = document.getElementById('arenaCreatedTitle');
    const list = document.getElementById('arenaTokensList');
    if (!box || !title || !list) return;

    box.style.display = 'flex';
    title.textContent = `✓ Match ${res.matchId} (${res.status})`;

    const raceNames = ['Humanoids', 'Rabbitoids', 'Insectoids', 'Nucleids', 'Silicanoids', 'Antethereals'];
    const seatsToShow =
      res.agentSeats.length > 0
        ? res.agentSeats
        : Object.keys(res.empireTokens)
            .map(Number)
            .sort((a, b) => a - b);
    list.innerHTML = '';

    if (res.agentSeats.length === 0) {
      const note = document.createElement('div');
      note.style.fontSize = '0.65rem';
      note.style.color = 'var(--muted)';
      note.style.marginBottom = '4px';
      note.textContent =
        'Realtime drop-in mode: all empires run on Governor AI, or connect Claude via Copy MCP URL below at any time.';
      list.appendChild(note);
    }

    const cliServer = serverUrl.startsWith('https://')
      ? `http://127.0.0.1:8080`
      : serverUrl;

    const copyText = (value: string, btn: HTMLButtonElement, origLabel: string) => {
      const markCopied = () => {
        btn.textContent = '✓ Copied';
        setTimeout(() => {
          btn.textContent = origLabel;
        }, 1400);
      };
      const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } catch {
          // ignore
        }
        document.body.removeChild(ta);
        markCopied();
      };
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(value).then(markCopied).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
    };

    for (const seat of seatsToShow) {
      const token = res.empireTokens[String(seat)];
      if (!token) continue;
      const mcpUrl = res.mcpUrls?.[String(seat)] ?? `${serverUrl.replace(/\/+$/, '')}/mcp/${token}`;
      const cmd = `python3 tools/llm_agent.py --server ${cliServer} --match ${res.matchId} --token ${token} --mock`;

      const row = document.createElement('div');
      row.className = 'arena-token-row';

      const top = document.createElement('div');
      top.className = 'arena-token-top';
      const label = document.createElement('span');
      const rName = raceNames[seat] ?? `Empire #${seat + 1}`;
      label.textContent = `Seat #${seat} • ${rName}`;

      const btnGroup = document.createElement('div');
      btnGroup.style.display = 'flex';
      btnGroup.style.gap = '4px';

      const maskedMcpUrl = '••••••••••••••••';

      const copyMcpBtn = document.createElement('button');
      copyMcpBtn.className = 'hud-btn active';
      copyMcpBtn.style.padding = '2px 6px';
      copyMcpBtn.style.fontSize = '0.6rem';
      copyMcpBtn.textContent = '🔌 Copy MCP URL';
      copyMcpBtn.title = 'Copy full MCP URL to clipboard';
      copyMcpBtn.addEventListener('click', () => copyText(mcpUrl, copyMcpBtn, '🔌 Copy MCP URL'));

      const copyCliBtn = document.createElement('button');
      copyCliBtn.className = 'hud-btn';
      copyCliBtn.style.padding = '2px 6px';
      copyCliBtn.style.fontSize = '0.6rem';
      copyCliBtn.textContent = '📋 Copy CLI';
      copyCliBtn.title = 'Copy CLI agent command to clipboard';
      copyCliBtn.addEventListener('click', () => copyText(cmd, copyCliBtn, '📋 Copy CLI'));

      const revealBtn = document.createElement('button');
      revealBtn.className = 'hud-btn';
      revealBtn.style.padding = '2px 5px';
      revealBtn.style.fontSize = '0.6rem';
      revealBtn.textContent = '👁';
      revealBtn.title = 'Temporarily reveal MCP URL (auto-hides in 8s)';

      const mcpDiv = document.createElement('div');
      mcpDiv.className = 'arena-token-cmd';
      mcpDiv.textContent = maskedMcpUrl;

      let revealed = false;
      let hideTimer: number | null = null;
      const setRevealed = (show: boolean) => {
        revealed = show;
        mcpDiv.textContent = show ? mcpUrl : maskedMcpUrl;
        revealBtn.textContent = show ? '🙈' : '👁';
        revealBtn.classList.toggle('active', show);
        if (hideTimer !== null) {
          window.clearTimeout(hideTimer);
          hideTimer = null;
        }
        if (show) {
          hideTimer = window.setTimeout(() => setRevealed(false), 8000);
        }
      };
      revealBtn.addEventListener('click', () => setRevealed(!revealed));

      btnGroup.appendChild(revealBtn);
      btnGroup.appendChild(copyMcpBtn);
      btnGroup.appendChild(copyCliBtn);

      top.appendChild(label);
      top.appendChild(btnGroup);

      row.appendChild(top);
      row.appendChild(mcpDiv);
      list.appendChild(row);
    }
  }

  public setTransportMode(mode: TransportMode): void {
    const isRemote = mode === 'remote';
    document.getElementById('btnModeLocal')?.classList.toggle('active', !isRemote);
    document.getElementById('btnModeRemote')?.classList.toggle('active', isRemote);

    const arenaBar = document.getElementById('arenaBar');
    if (arenaBar) arenaBar.style.display = isRemote ? 'flex' : 'none';

    const feedPanel = document.getElementById('arenaFeedPanel');
    if (feedPanel) feedPanel.style.display = isRemote ? 'flex' : 'none';

    // Keep speed & pause controls active in BOTH Local WASM and Remote Arena (controls server pacing!)
    const speedWrap = document.querySelector<HTMLElement>('.speed-controls');
    if (speedWrap) {
      speedWrap.style.opacity = '1';
      speedWrap.style.pointerEvents = 'auto';
    }
    const resetBtn = document.getElementById('btnReset') as HTMLButtonElement | null;
    if (resetBtn) {
      resetBtn.disabled = isRemote;
      resetBtn.style.opacity = isRemote ? '0.4' : '1';
    }
  }

  public setArenaServerUrl(url: string): void {
    const input = document.getElementById('arenaServerInput') as HTMLInputElement | null;
    if (input) input.value = url;
  }

  public setArenaMatchList(matches: ArenaMatchSummary[], selectedId?: string): void {
    const sel = document.getElementById('arenaMatchSelect') as HTMLSelectElement | null;
    if (!sel) return;
    const prev = selectedId ?? sel.value;
    if (matches.length === 0) {
      sel.innerHTML = '<option value="">-- No active matches --</option>';
      return;
    }
    sel.innerHTML = matches
      .map((m) => {
        const scen = m.scenarioName ?? 'Standard';
        const gSize = m.galaxySize ?? 'Small';
        const pCnt = m.totalPlanets ?? m.planetCount;
        const eCnt = m.numEmpires ?? m.empireCount;
        const mode = m.executionMode === 'lockstepEpoch' ? 'Lockstep' : 'Realtime';
        return `<option value="${m.matchId}">${m.matchId.slice(0, 8)} | ${scen} · ${gSize} (${pCnt}p) · ${eCnt} races · Yr ${Math.floor(m.year)} · ${mode}</option>`;
      })
      .join('');
    if (prev && matches.some((m) => m.matchId === prev)) {
      sel.value = prev;
    } else if (matches.length > 0) {
      sel.value = matches[0].matchId;
    }
  }

  public setMcpSeats(seats: import('./types').McpSeatPublicInfo[], activeMatchId: string | null): void {
    this.configuredMcpSeatCount = seats.length;
    if (!this.userEditedAgentSeats && seats.length > 0) {
      this.applyDefaultAgentSeatCount(seats.length);
    }
    const bar = document.getElementById('arenaMcpSeatsBar');
    if (!bar) return;
    if (seats.length === 0) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    bar.style.display = 'flex';
    const srv =
      (document.getElementById('arenaServerInput') as HTMLInputElement | null)?.value ??
      'http://localhost:8080';
    bar.innerHTML = '<span class="arena-mcp-label">MCP SEATS</span>';
    for (const seat of seats) {
      const isBoundHere =
        seat.status === 'bound' && !!activeMatchId && seat.matchId === activeMatchId;
      const isBoundElsewhere =
        seat.status === 'bound' && (!activeMatchId || seat.matchId !== activeMatchId);
      const empLabel = seat.empireName ?? `Emp#${(seat.empireIdx ?? 0) + 1}`;

      const chip = document.createElement('span');
      chip.className = `arena-mcp-chip ${isBoundHere ? 'bound' : 'idle'}`;
      const txt = document.createElement('span');
      if (isBoundHere) {
        txt.textContent = `${seat.seatName} → ${empLabel}`;
        chip.title = `${seat.seatName} is playing as ${empLabel} in this match (${seat.matchId})`;
      } else if (isBoundElsewhere) {
        const shortMid = seat.matchId ? seat.matchId.slice(0, 6) : '?';
        txt.textContent = `${seat.seatName}: in ${shortMid} (${empLabel})`;
        chip.title = `${seat.seatName} is currently bound in another match (${seat.matchId}) as ${empLabel}`;
      } else {
        txt.textContent = `${seat.seatName}: IDLE`;
        chip.title = `${seat.seatName} is idle in the lobby`;
      }
      chip.appendChild(txt);

      const actBtn = document.createElement('button');
      actBtn.className = 'hud-btn';
      actBtn.style.padding = '1px 5px';
      actBtn.style.fontSize = '0.58rem';
      if (isBoundHere) {
        actBtn.textContent = 'Unbind';
        actBtn.addEventListener('click', () => {
          this.callbacks.onArenaBindMcpSeat?.(srv, seat.seatName, null);
        });
      } else if (isBoundElsewhere) {
        actBtn.textContent = activeMatchId ? 'Bind here' : 'Unbind';
        actBtn.addEventListener('click', () => {
          if (activeMatchId) {
            this.callbacks.onArenaBindMcpSeat?.(srv, seat.seatName, activeMatchId, 0);
          } else {
            this.callbacks.onArenaBindMcpSeat?.(srv, seat.seatName, null);
          }
        });
      } else {
        actBtn.textContent = 'Bind';
        actBtn.disabled = !activeMatchId;
        actBtn.addEventListener('click', () => {
          if (activeMatchId) {
            this.callbacks.onArenaBindMcpSeat?.(srv, seat.seatName, activeMatchId, 0);
          }
        });
      }
      chip.appendChild(actBtn);
      bar.appendChild(chip);
    }
  }

  public setArenaConnectionState(
    state: 'connecting' | 'connected' | 'disconnected' | 'error',
    detail?: string,
  ): void {
    const badge = document.getElementById('arenaConnBadge');
    const info = document.getElementById('arenaEpochInfo');
    if (badge) {
      badge.className = 'arena-badge';
      if (state === 'connected') {
        badge.textContent = 'LIVE';
        badge.classList.add('live');
      } else if (state === 'connecting') {
        badge.textContent = 'SYNC';
        badge.classList.add('waiting');
      } else if (state === 'error') {
        badge.textContent = 'ERR';
        badge.classList.add('error');
      } else {
        badge.textContent = 'OFFLINE';
      }
    }
    if (info && detail) {
      info.textContent = detail;
    }
  }

  private stopLobbyCountdownTimer(): void {
    if (this.lobbyTimerId !== null) {
      window.clearInterval(this.lobbyTimerId);
      this.lobbyTimerId = null;
    }
  }

  private computeLobbyRemainingSec(summary: ArenaMatchSummary): number | null {
    if (summary.status !== 'WaitingForAgents') return null;
    if (summary.lobbyDeadlineMs != null) {
      return Math.max(0, Math.ceil((summary.lobbyDeadlineMs - Date.now()) / 1000));
    }
    return summary.lobbyRemainingSec ?? null;
  }

  private renderLobbyHudAndDrawer(summary: ArenaMatchSummary): void {
    const remSec = this.computeLobbyRemainingSec(summary);
    const isLobby = summary.status === 'WaitingForAgents' && remSec !== null;
    const badge = document.getElementById('arenaConnBadge');
    const info = document.getElementById('arenaEpochInfo');
    const waitPill = document.getElementById('arenaWaitPill');
    const lobbyBox = document.getElementById('arenaLobbyBox');
    const lobbyCountdown = document.getElementById('arenaLobbyCountdown');
    const lobbySeatsList = document.getElementById('arenaLobbySeatsList');

    const reqCnt = summary.requiredAgentCount ?? (summary.openAgentSeats ?? summary.agentSeats).length;
    const joinedCnt = summary.joinedAgentCount ?? 0;

    if (badge) {
      badge.className = 'arena-badge';
      if (summary.replayOf) {
        badge.textContent =
          summary.status === 'Finished' ? 'REPLAY END' : summary.paused ? 'REPLAY ⏸' : 'REPLAY';
        badge.classList.add('replay');
      } else if (summary.status === 'Aborted') {
        badge.textContent = 'ABORTED';
        badge.classList.add('aborted');
      } else if (summary.status === 'Finished') {
        badge.textContent = 'FINISHED';
        badge.classList.add('finished');
      } else if (isLobby) {
        badge.textContent = `LOBBY ${remSec}s`;
        badge.classList.add('waiting');
      } else if (summary.paused) {
        badge.textContent = 'PAUSED';
        badge.classList.add('waiting');
      } else if (summary.status === 'WaitingForAgents') {
        badge.textContent = 'BARRIER';
        badge.classList.add('waiting');
      } else {
        badge.textContent = 'LIVE';
        badge.classList.add('live');
      }
    }

    const spd = summary.speedMult ?? 1.0;
    const spdLabel = summary.paused ? '⏸ Paused' : `${spd}x`;
    if (info) {
      const waitTxt = summary.replayOf
        ? `Replay of ${summary.replayOf} • tick ${summary.tick}/${summary.replayTotalTicks ?? '?'}${summary.replayDivergence ? ' • ⚠ diverged' : ''}`
        : isLobby
        ? `Lobby ${joinedCnt}/${reqCnt} joined • Auto-start in ${remSec}s`
        : summary.status === 'WaitingForAgents' && summary.waitingForSeats.length > 0
          ? `Waiting seats [${summary.waitingForSeats.join(', ')}]`
          : summary.status === 'Aborted'
            ? 'Aborted by admin • No winner'
            : summary.status === 'Finished'
            ? `Winner: Empire #${(summary.winner ?? 0) + 1}`
            : `${spdLabel} (${summary.planetCount}p)`;
      info.textContent = `Match ${summary.matchId} • Ep#${summary.epoch} • ${waitTxt}`;
    }

    if (waitPill) {
      if (isLobby) {
        waitPill.style.display = 'inline-block';
        waitPill.textContent = `LOBBY ${joinedCnt}/${reqCnt} (${remSec}s)`;
      } else if (summary.status === 'WaitingForAgents' && summary.waitingForSeats.length > 0) {
        waitPill.style.display = 'inline-block';
        waitPill.textContent = `WAIT [${summary.waitingForSeats.join(',')}]`;
      } else {
        waitPill.style.display = 'none';
      }
    }

    if (lobbyBox) {
      if (isLobby) {
        lobbyBox.style.display = 'flex';
        if (lobbyCountdown) {
          lobbyCountdown.textContent = `WAITING FOR AGENTS · ${joinedCnt}/${reqCnt} JOINED · AUTO-START IN ${remSec}s`;
        }
        if (lobbySeatsList && summary.seats) {
          lobbySeatsList.innerHTML = summary.seats
            .map((s) => {
              if (s.seatRole === 'bot' || s.joinState === 'bot') {
                return `<span class="arena-lobby-seat-pill bot">${s.name}: BOT</span>`;
              }
              if (s.joinState === 'occupied' || s.occupied) {
                const who = s.joinedBy ? ` (${s.joinedBy})` : '';
                return `<span class="arena-lobby-seat-pill joined">${s.name}: JOINED${who}</span>`;
              }
              return `<span class="arena-lobby-seat-pill open">${s.name}: OPEN</span>`;
            })
            .join('');
        }
      } else {
        lobbyBox.style.display = 'none';
      }
    }
  }

  public updateArenaStatus(summary: ArenaMatchSummary): void {
    const transitionedLobbyToRunning =
      this.prevArenaMatchId === summary.matchId &&
      this.prevMatchStatus === 'WaitingForAgents' &&
      summary.status === 'Running';

    this.prevArenaMatchId = summary.matchId;
    this.prevMatchStatus = summary.status;
    this.activeLobbySummary = summary;

    const execToggle = document.getElementById('btnArenaExecToggle');
    const modeLabel = summary.executionMode === 'lockstepEpoch' ? '🔒 Lockstep' : '⚡ Realtime';
    if (execToggle) {
      execToggle.textContent = modeLabel;
      execToggle.classList.toggle('active', summary.executionMode !== 'lockstepEpoch');
    }

    this.renderLobbyHudAndDrawer(summary);

    const isLobby =
      summary.status === 'WaitingForAgents' &&
      (summary.lobbyDeadlineMs != null || summary.lobbyRemainingSec != null);

    if (isLobby) {
      if (this.lobbyTimerId === null) {
        this.lobbyTimerId = window.setInterval(() => {
          if (this.activeLobbySummary && this.activeLobbySummary.status === 'WaitingForAgents') {
            this.renderLobbyHudAndDrawer(this.activeLobbySummary);
          } else {
            this.stopLobbyCountdownTimer();
          }
        }, 1000);
      }
    } else {
      this.stopLobbyCountdownTimer();
    }

    // Auto-close side drawer as soon as match transitions from WaitingForAgents -> Running
    if (transitionedLobbyToRunning) {
      this.closeAllDrawers();
    }
  }

  public clearArenaFeed(): void {
    this.arenaFeedCount = 0;
    const body = document.getElementById('arenaFeedBody');
    if (body) {
      body.innerHTML =
        '<div class="arena-feed-empty">Waiting for AI reasoning, diplomatic cables &amp; sector directives...</div>';
    }
  }

  public appendArenaFeedEvent(ev: ArenaFeedEvent): void {
    const body = document.getElementById('arenaFeedBody');
    if (!body) return;
    if (this.arenaFeedCount === 0) {
      body.innerHTML = '';
    }
    this.arenaFeedCount += 1;

    const kindIcons: Record<ArenaFeedEvent['kind'], string> = {
      StrategyUpdate: '♟️',
      Reasoning: '🧠',
      DipMessage: '📨',
      DiplomacyChange: '🤝',
      SectorDirective: '🎯',
      ScoutSector: '🔭',
      ProbeWormhole: '🕳️',
      BuildHub: '🌀',
      PolicyUpdate: '📜',
      EpochStatus: '⏱',
      MatchFinished: '🏆',
      MatchAborted: '⏹',
      ReplayDivergence: '⚠️',
    };

    const item = document.createElement('div');
    item.className = 'arena-feed-item';
    item.style.borderLeftColor = ev.empireColor || '#38bdf8';

    const meta = document.createElement('div');
    meta.className = 'arena-feed-meta';

    const empSpan = document.createElement('span');
    empSpan.className = 'arena-feed-emp';
    empSpan.style.color = ev.empireColor || '#38bdf8';
    empSpan.textContent = `${kindIcons[ev.kind] ?? '•'} ${ev.empireName}`;

    const tagSpan = document.createElement('span');
    tagSpan.className = 'arena-feed-tag';
    tagSpan.textContent = `Ep#${ev.epoch} • Yr ${ev.year.toFixed(1)} • ${ev.kind}`;

    meta.appendChild(empSpan);
    meta.appendChild(tagSpan);
    item.appendChild(meta);

    if (ev.kind === 'StrategyUpdate' && ev.strategy) {
      const strat = ev.strategy;
      const head = document.createElement('div');
      head.className = 'arena-strategy-head';

      if (strat.phase) {
        const badge = document.createElement('span');
        badge.className = 'arena-phase-badge';
        badge.textContent = strat.phase;
        head.appendChild(badge);
      }

      const rat = document.createElement('span');
      rat.className = 'arena-feed-text';
      rat.textContent = strat.rationale || ev.summary;
      head.appendChild(rat);
      item.appendChild(head);

      if (strat.priorities.length > 0 || strat.pivotTriggers.length > 0 || strat.diplomacyNotes) {
        const details = document.createElement('details');
        details.className = 'arena-strategy-details';
        const sum = document.createElement('summary');
        sum.textContent = `Priorities (${strat.priorities.length}) • Pivot Triggers (${strat.pivotTriggers.length})`;
        details.appendChild(sum);

        if (strat.priorities.length > 0) {
          const secTitle = document.createElement('div');
          secTitle.className = 'arena-strategy-sub';
          secTitle.textContent = 'PRIORITIES';
          details.appendChild(secTitle);
          const ul = document.createElement('ul');
          ul.className = 'arena-strategy-list';
          for (const p of strat.priorities) {
            const li = document.createElement('li');
            li.textContent = p;
            ul.appendChild(li);
          }
          details.appendChild(ul);
        }

        if (strat.pivotTriggers.length > 0) {
          const secTitle = document.createElement('div');
          secTitle.className = 'arena-strategy-sub';
          secTitle.textContent = 'PIVOT TRIGGERS';
          details.appendChild(secTitle);
          const ul = document.createElement('ul');
          ul.className = 'arena-strategy-list';
          for (const t of strat.pivotTriggers) {
            const li = document.createElement('li');
            li.textContent = t;
            ul.appendChild(li);
          }
          details.appendChild(ul);
        }

        if (strat.diplomacyNotes) {
          const dip = document.createElement('div');
          dip.className = 'arena-strategy-dip';
          dip.textContent = `DIPLOMACY: ${strat.diplomacyNotes}`;
          details.appendChild(dip);
        }

        item.appendChild(details);
      }
    } else {
      const text = document.createElement('div');
      text.className = 'arena-feed-text';
      text.textContent = ev.summary;
      item.appendChild(text);
    }

    body.prepend(item);
    while (body.children.length > 150) {
      body.lastElementChild?.remove();
    }
  }
}
