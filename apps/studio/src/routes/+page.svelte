<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Papa from 'papaparse';
  import { asset } from '$app/paths';
  import {
    Aperture, ArrowDown, ArrowDownToLine, ArrowUp, Camera, ChevronDown, ChevronRight, Circle,
    CircleHelp, Clapperboard, Crosshair, Database, Diamond, Eye, EyeOff, FilePlus2, FolderOpen,
    Focus, Globe2, Grid3X3, Hand, Layers3, LockKeyhole, MapPin, Maximize, Minus,
    PanelLeft, Plus, Redo2, Route, Save, Undo2, UnlockKeyhole, X
  } from '@lucide/svelte';
  import '@fontsource-variable/inter';
  import '@fontsource/ibm-plex-mono/400.css';
  import './studio.css';
  import { cameraProperties, evaluate, fps, keyframe, timecode } from '../../../../packages/animation';
  import { cachedDatasets, clearDatasetCache, dataset, loadCatalog, resolveSources, sourceKey, type CatalogEntry } from '../../../../packages/geography/catalog';
  import { clamp, overview } from '../../../../packages/geography/projections';
  import { parseProject, projectLimit, serializeProject } from '../../../../packages/project';
  import { projectedRenderer, type SceneRenderer } from '../../../../packages/renderer';
  import { alaskaLocator, applyPreset, drawOn, freshShot, presets, projectFrom } from '../../../../packages/scene/examples';
  import {
    geographicAsset, makeLayer, makeStyle, projections, uid, type Camera as SceneCamera, type Coordinate, type GeographicAsset, type GeographicSeries, type Layer,
    type Project, type Projection, type Property, type Shot, type Style, type Track
  } from '../../../../packages/scene';
  import arcticSeaIceFile from '../../../../assets/examples/Arctic Sea Ice 2024.boreal?raw';
  import arcticExpeditionFile from '../../../../assets/examples/Arctic Expedition.boreal?raw';
  import Timeline from '../lib/Timeline.svelte';
  import Inspector from '../lib/Inspector.svelte';
  import { exportShot, type Format } from '../lib/export';
  import { approveDiscard, desktop, encoderStatus, onNativeDrop, openNativeProject, readNativeGeography, saveProject } from '../lib/platform';

  const recoveryKey = 'boreal-recovery-v1';
  const layoutKey = 'boreal-layout-v1';
  const defaultCatalog = asset('geography/catalog.json');
  function arcticExpedition(): Project {
    return { ...parseProject(arcticExpeditionFile), id: uid() };
  }
  const initial = arcticExpedition();
  let project = $state.raw<Project>(initial);
  let undo = $state.raw<Project[]>([]);
  let redo = $state.raw<Project[]>([]);
  let savedPath = $state<string>();
  let saving = $state(false);
  let projectSession = 0;
  let saved = $state.raw<Project>(initial);
  let recent = $state<string[]>([]);
  let pendingRecovery = $state.raw<{ project: Project; path?: string }>();
  let autosaveError = $state(false);
  const dirty = $derived(saved !== project);
  const shot = $derived(project.shots.find((item) => item.id === project.activeShot)!);
  let frame = $state(184);
  const evaluated = $derived(evaluate(shot, frame));
  let selection = $state([initial.shots[0].layers[0].id]);
  const selected = $derived(selection[0] ?? 'shot');
  const activeLayer = $derived(shot.layers.find((layer) => layer.id === selected));
  let selectedKeys = $state<{ track: string; frame: number }[]>([]);
  let keyClipboard: { target: string; property: Property; value: Track['keys'][number]['value']; offset: number }[] = [];
  let autoKey = $state(false);
  let playing = $state(false);
  let loop = $state(true);
  let first = $state(0);
  let last = $state(359);
  let rAF = 0;
  let gridGuides = $state(false);
  let checker = $state(false);
  let quality = $state<'Draft' | 'Half' | 'Full'>('Full');
  let dark = $state(true);
  let tool = $state<'pan' | 'route' | 'marker' | 'edit-route'>('pan');
  let editedRouteId = $state<string>();
  let waypoint = $state(0);
  let insertingWaypoint = $state(false);
  let waypointDrag = $state.raw<{ index: number; pointer: number; point?: Coordinate }>();
  const editableRoute = $derived(activeLayer?.kind === 'route' && activeLayer.visible && !activeLayer.locked &&
    !shot.layers.some((layer) => layer.id === activeLayer?.group && (!layer.visible || layer.locked)) ? activeLayer : undefined);
  const editingRoute = $derived(tool === 'edit-route' && editableRoute?.id === editedRouteId ? editableRoute : undefined);
  const editingPoints = $derived.by(() => {
    const points = editingRoute?.points ?? [];
    const drag = waypointDrag;
    return drag?.point ? points.map((point, index) => index === drag.index ? drag.point! : point) : points;
  });
  const waypointPositions = $derived.by(() => {
    if (!editingRoute) return [];
    const view = renderer.view(evaluated, Math.max(1, canvasSize.width - 2), Math.max(1, canvasSize.height - 2));
    return editingPoints.map(view.project);
  });
  let coords = $state<Coordinate | null>(null);
  let routeDraft = $state.raw<Coordinate[]>([]);
  let pan = $state<{ x: number; y: number; camera: SceneCamera; pointer: number }>();
  let previewCamera = $state<SceneCamera>();
  let left = $state<'layers' | 'sources' | 'assets' | 'presets'>('layers');
  let showSidebars = $state(true);
  let leftWidth = $state(244);
  let rightWidth = $state(280);
  let timelineHeight = $state(229);
  let search = $state('');
  let menu = $state<'file' | 'add' | 'layer' | 'help' | null>(null);
  let layerMenu = $state<HTMLDivElement>();
  let menuAnchor = $state.raw<{ x: number; y: number; trigger: HTMLElement }>();

  async function openLayerMenu(event: MouseEvent | KeyboardEvent, layer?: Layer) {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const trigger = element.querySelector<HTMLElement>('.layer-name') ?? element;
    if (!layer && menu === 'layer') { menu = null; return; }
    if (layer && !selection.includes(layer.id)) {
      select(layer.id);
      selectedKeys = [];
    }
    const bounds = trigger.getBoundingClientRect();
    const atPointer = event instanceof MouseEvent && event.type === 'contextmenu' && !!(event.clientX || event.clientY);
    menuAnchor = {
      x: atPointer ? event.clientX : bounds.left,
      y: atPointer ? event.clientY : layer ? bounds.bottom : bounds.top - 4,
      trigger
    };
    menu = 'layer';
    await tick();
    if (menu !== 'layer' || !layerMenu) return;
    const rect = layerMenu.getBoundingClientRect();
    const y = !layer || menuAnchor.y + rect.height > window.innerHeight ? menuAnchor.y - rect.height : menuAnchor.y;
    layerMenu.style.left = clamp(menuAnchor.x, 4, Math.max(4, window.innerWidth - rect.width - 4)) + 'px';
    layerMenu.style.top = clamp(y, 4, Math.max(4, window.innerHeight - rect.height - 4)) + 'px';
    layerMenu.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }
  function dismissLayerMenu(event: PointerEvent) {
    if (menu !== 'layer') return;
    const target = event.target as Node;
    if (!layerMenu?.contains(target) && !menuAnchor?.trigger.contains(target)) menu = null;
  }
  let modal = $state<'new' | 'export' | null>(null);
  let dialog: HTMLDialogElement;
  let fileInput: HTMLInputElement;
  let importInput: HTMLInputElement;
  let newName = $state('');
  let message = $state('');
  let error = $state('');
  let catalog = $state.raw<CatalogEntry[]>([]);
  let catalogURL = $state('');
  let catalogLoading = $state(true);
  let catalogController: AbortController | undefined;
  let missing = $state<string[]>([]);
  let sourceLoading = $state(true);
  let renderer = $state.raw<SceneRenderer>(projectedRenderer(new Map()));
  let sources = $state.raw(new Map<string, GeographicAsset>());
  const selectedSeries = $derived.by(() => {
    const source = activeLayer?.source;
    const data = source ? sources.get(sourceKey(source)) : undefined;
    return data?.type === 'GeographicSeries' ? data : undefined;
  });
  let canvas = $state<HTMLCanvasElement>();
  let composition = $state<HTMLDivElement>();
  let viewer = $state<HTMLDivElement>();
  let viewSize = $state({ width: 0, height: 0 });
  let fit = $state<'fit' | 'actual'>('fit');
  let local = $state(false);
  let encoder = $state(false);
  let format = $state<Format>('png-sequence');
  let pass = $state('');
  let range = $state(false);
  let progress = $state<{ done: number; total: number; encoding?: boolean }>();
  let exportController: AbortController | undefined;
  let exportBusy = $state(false);
  let customPresets = $state<{ name: string; background: Shot['background']; styles: { kind: Layer['kind']; name: string; style: Style }[] }[]>([]);
  let presetName = $state('');
  let inactiveGroups = $state<string[]>([]);
  let online = $state(true);
  let bundled = $state<string[]>([]);
  let installed = $state<string[]>([]);
  let downloadInfo = $state<{ name: string; done: number; total: number }>();
  let downloadController: AbortController | undefined;
  const sourceSignature = $derived(JSON.stringify(shot.layers.filter((item) => item.source).map((item) => item.source)));
  const canvasSize = $derived.by(() => {
    const shade = Math.min(Math.max(1, viewSize.width - 42) / shot.width, Math.max(1, viewSize.height - 38) / shot.height);
    const scale = fit === 'actual' ? 1 : shade;
    return { width: Math.round(shot.width * scale), height: Math.round(shot.height * scale) };
  });
  const typeIcon = { line: Aperture, fill: Layers3, label: MapPin, route: Route, marker: MapPin, grid: Grid3X3, circle: Circle, group: FolderOpen };

  function status(text: string) { message = text; error = ''; }
  function fail(reason: unknown) { error = reason instanceof Error ? reason.message : String(reason); message = ''; }
  function commit(update: (draft: Project, shot: Shot) => void) {
    const draft = { ...project, shots: [...project.shots], assets: { ...project.assets } };
    const active = draft.shots.findIndex((item) => item.id === draft.activeShot);
    draft.shots[active] = structuredClone(draft.shots[active]);
    update(draft, draft.shots.find((item) => item.id === draft.activeShot)!);
    undo = [...undo.slice(-39), project];
    redo = [];
    project = draft;
  }
  function history(back: boolean) {
    const stack = back ? undo : redo;
    const replacement = stack.at(-1);
    if (!replacement) return;
    stop();
    if (back) { undo = stack.slice(0, -1); redo = [...redo, project]; }
    else { redo = stack.slice(0, -1); undo = [...undo, project]; }
    project = replacement;
    selectedKeys = [];
    if (!['camera', 'shot'].includes(selected) && !shot.layers.some((layer) => layer.id === selected)) selection = ['shot'];
    first = Math.min(first, shot.frames - 1);
    last = Math.min(last, shot.frames - 1);
    seek(frame);
    status(back ? 'Undo' : 'Redo');
  }
  function remember(path: string) {
    recent = [path, ...recent.filter((item) => item !== path)].slice(0, 6);
    try { localStorage.setItem('boreal-recent', JSON.stringify(recent)); } catch { /* browser storage is optional */ }
  }
  function replace(next: Project, path?: string, recovered = false) {
    projectSession++;
    stop(); menu = null; routeDraft = []; tool = 'pan'; frame = 0;
    undo = []; redo = []; selectedKeys = []; selection = ['shot']; loadedSignature = ''; project = next; savedPath = path;
    saved = recovered ? structuredClone(next) : next;
    first = 0; last = next.shots.find((item) => item.id === next.activeShot)!.frames - 1;
    if (path) remember(path);
    if (!recovered) { pendingRecovery = undefined; clearRecovery(); }
  }
  function clearRecovery() {
    try { localStorage.removeItem(recoveryKey); } catch { /* browser storage is optional */ }
  }
  async function restoreRecovery() {
    const recovery = pendingRecovery;
    if (!recovery || !await mayReplace()) return;
    replace(recovery.project, recovery.path, true);
    pendingRecovery = undefined;
    status('Recovery restored');
  }
  async function mayReplace() { return !dirty || approveDiscard('Discard edits to the current project?'); }
  async function saveCurrent(as = false) {
    menu = null;
    if (saving) return;
    saving = true;
    const snapshot = project;
    const session = projectSession;
    try {
      const result = await saveProject(snapshot, as ? undefined : savedPath);
      if (result && session === projectSession) {
        saved = snapshot; savedPath = result.path; pendingRecovery = undefined;
        if (result.path) remember(result.path);
        if (project === snapshot) clearRecovery();
        status('Project saved');
      }
    } catch (reason) { fail(reason); }
    finally { saving = false; }
  }
  async function openCurrent(path?: string) {
    menu = null;
    if (!local) { fileInput.click(); return; }
    try {
      const result = await openNativeProject(path);
      if (result && await mayReplace()) { replace(result.project, result.path); status('Project opened'); }
    } catch (reason) { fail(reason); }
  }
  async function fileOpen(file?: File) {
    if (!file) return;
    try {
      if (file.size > projectLimit) throw new Error('Project exceeds the 50 MiB size limit.');
      const next = parseProject(await file.text());
      if (await mayReplace()) { replace(next); status('Project opened'); }
    } catch (reason) { fail(reason); }
  }
  function openNew() { menu = null; newName = ''; modal = 'new'; }
  async function newProject(event: SubmitEvent) {
    event.preventDefault();
    if (await mayReplace()) {
      replace(projectFrom(freshShot('Shot 01'), newName.trim() || 'Untitled Project'));
      modal = null; status('Project created');
    }
  }
  function arcticSeaIce(): Project {
    return { ...parseProject(arcticSeaIceFile), id: uid() };
  }
  async function example(makeProject: () => Project, openFrame = 0) {
    if (!await mayReplace()) return;
    const next = makeProject();
    replace(next);
    if (makeProject === arcticExpedition) {
      frame = openFrame;
      selection = [next.shots[0].layers[0].id];
    } else if (makeProject === arcticSeaIce) {
      const layer = next.shots[0].layers.find((item) => item.showObservationLabel);
      if (layer) selection = [layer.id];
    }
    status('Example opened');
  }
  async function saveExample(makeProject: () => Project) {
    menu = null;
    try {
      if (await saveProject(makeProject())) status('Example copy saved');
    } catch (reason) { fail(reason); }
  }
  function switchShot(id: string) {
    if (shot.id === id) return;
    stop();
    commit((draft) => { draft.activeShot = id; });
    selection = ['shot']; selectedKeys = []; first = 0; last = shot.frames - 1; frame = 0;
  }
  function addShot() {
    menu = null;
    if (project.shots.length >= 50) { fail('A project can contain up to 50 shots.'); return; }
    stop();
    const scene = freshShot('Shot ' + String(project.shots.length + 1).padStart(2, '0'));
    commit((draft) => { draft.shots.push(scene); draft.activeShot = scene.id; });
    selection = ['shot']; selectedKeys = []; first = 0; last = scene.frames - 1; frame = 0;
  }
  function setGeographicTime(value: number) {
    if (!Number.isFinite(value) || value < -62135596800000 || value > 253402300799999) return;
    stop();
    commit((_, scene) => {
      if (autoKey || scene.tracks.some((track) => track.target === 'shot' && track.property === 'geographicTime')) {
        keyframe(scene, 'shot', 'geographicTime', frame, value);
      } else scene.geographicTime = value;
    });
  }
  function updateShot(values: Partial<Shot>) {
    stop();
    commit((_, scene) => {
      Object.assign(scene, values);
      if (values.frames !== undefined) scene.tracks = scene.tracks.map((track) =>
        ({ ...track, keys: track.keys.filter((key) => key.frame < scene.frames) })).filter((track) => track.keys.length);
    });
    if (values.frames !== undefined) { last = shot.frames - 1; first = Math.min(first, last); seek(frame); selectedKeys = []; }
  }
  function setProjection(projection: Projection) {
    stop();
    commit((_, scene) => {
      scene.projection = projection;
      scene.camera = { ...overview[projection] };
      scene.tracks = scene.tracks.filter((track) => track.target !== 'camera');
      const circle = scene.layers.find((layer) => layer.kind === 'circle');
      if (circle) circle.name = projection === 'EPSG:3031' ? 'Antarctic Circle' : 'Arctic Circle';
    });
    selectedKeys = [];
    status('Projection changed. Camera reset to its regional overview.');
  }
  const select = (id: string, extend = false) => {
    if (extend && !['shot', 'camera'].includes(id) && !['shot', 'camera'].includes(selected)) {
      selection = selection.includes(id) ? selection.filter((item) => item !== id) : [id, ...selection];
    } else selection = [id];
  };
  function addLayer(layer: Layer, temporal?: { series: GeographicSeries; embed?: boolean; attribution?: string }) {
    if (shot.layers.length >= 500) { fail('This shot has reached its layer limit.'); return false; }
    commit((draft, scene) => {
      if (temporal) {
        scene.geographicTime ??= Date.parse(temporal.series.observations[0].start);
        if (temporal.embed && layer.source) draft.assets[sourceKey(layer.source)] = temporal.series;
        const credit = temporal.attribution ?? temporal.series.credit;
        if (credit && !draft.attribution.includes(credit)) draft.attribution.push(credit);
      }
      scene.layers.unshift(layer);
    });
    selection = [layer.id]; left = 'layers'; menu = null;
    return true;
  }
  function layerAction(action: string) {
    menu = null;
    const ids = new Set(selection);
    const layers = shot.layers.filter((item) => ids.has(item.id) && !item.locked);
    if (!layers.length) return;
    if (action === 'group') {
      const candidates = layers.filter((layer) => layer.kind !== 'group');
      if (!candidates.length) return;
      if (shot.layers.length >= 500) { fail('This shot has reached its layer limit.'); return; }
      const group = makeLayer('Layer group', 'group');
      commit((_, scene) => {
        for (const layer of scene.layers) if (candidates.some((item) => item.id === layer.id)) layer.group = group.id;
        scene.layers.splice(scene.layers.findIndex((layer) => layer.group === group.id), 0, group);
      });
      selection = [group.id];
      return;
    }
    if (action === 'duplicate' && shot.layers.length + layers.length > 500) { fail('This shot has reached its layer limit.'); return; }
    const cloneIDs = new Map(layers.map((item) => [item.id, uid()]));
    commit((_, scene) => {
      if (action === 'delete') {
        const removed = new Set(layers.map((item) => item.id));
        scene.layers = scene.layers.filter((item) => !removed.has(item.id));
        for (const layer of scene.layers) if (layer.group && removed.has(layer.group)) delete layer.group;
        scene.tracks = scene.tracks.filter((item) => !removed.has(item.target));
      } else if (action === 'duplicate') {
        const duplicates = layers.map((item) => ({ ...structuredClone(item), id: cloneIDs.get(item.id)!, name: (item.name + ' copy').slice(0, 160),
          group: item.group ? cloneIDs.get(item.group) ?? item.group : undefined }));
        scene.layers.unshift(...duplicates);
        scene.tracks.push(...scene.tracks.filter((item) => cloneIDs.has(item.target))
          .map((item) => ({ ...structuredClone(item), id: uid(), target: cloneIDs.get(item.target)! })));
      } else if (action === 'ungroup') {
        for (const layer of scene.layers) if (ids.has(layer.id) || (layer.group && ids.has(layer.group))) delete layer.group;
      }
    });
    if (action === 'delete') selection = ['shot'];
    if (action === 'duplicate') selection = [...cloneIDs.values()];
  }
  function reorder(id: string, step: number) {
    const at = shot.layers.findIndex((item) => item.id === id);
    if (at < 0 || shot.layers[at].locked) return;
    const peers = shot.layers.filter((layer) => layer.group === shot.layers[at].group);
    const peerIndex = peers.findIndex((item) => item.id === id);
    const adjacent = peers[peerIndex + step];
    if (!adjacent) return;
    const to = shot.layers.findIndex((item) => item.id === adjacent.id);
    commit((_, scene) => {
      [scene.layers[at], scene.layers[to]] = [scene.layers[to], scene.layers[at]];
    });
  }
  function patchLayer(id: string, values: Partial<Layer>) {
    const layer = shot.layers.find((item) => item.id === id);
    if (!layer || (layer.locked && !('locked' in values) && !('visible' in values))) return;
    commit((_, scene) => Object.assign(scene.layers.find((item) => item.id === id)!, values));
  }
  function applyStyle(id: string, properties: Partial<Style>) {
    if (shot.layers.find((item) => item.id === id)?.locked) return;
    commit((_, scene) => {
      const layer = scene.layers.find((item) => item.id === id);
      if (!layer) return;
      for (const property of Object.keys(properties) as (keyof Style)[]) {
        const value = properties[property];
        if (value === undefined) continue;
        const animated = scene.tracks.some((track) => track.target === id && track.property === property);
        if (typeof value !== 'boolean' && (autoKey || animated)) keyframe(scene, id, property as Property, frame, value);
        else Object.assign(layer.style, { [property]: value });
      }
    });
  }
  function camera(properties: Partial<SceneCamera>) {
    stop();
    commit((_, scene) => {
      for (const property of cameraProperties) {
        const value = properties[property];
        if (value === undefined) continue;
        if (autoKey || scene.tracks.some((track) => track.target === 'camera' && track.property === property)) {
          keyframe(scene, 'camera', property, frame, value);
        } else scene.camera[property] = value;
      }
    });
  }
  function addKey(target: string, property: Property) {
    const value = target === 'camera' ? evaluated.camera[property as keyof SceneCamera] : target === 'shot' ? evaluated.geographicTime : evaluated.layers.find((item) => item.id === target)?.style[property as keyof Style];
    if (typeof value !== 'number' && typeof value !== 'string') return;
    commit((_, scene) => keyframe(scene, target, property, frame, value));
    status('Keyframe set at ' + timecode(frame, shot.rate));
  }
  function selectKey(track: string, value: number, extend: boolean) {
    const has = selectedKeys.some((item) => item.track === track && item.frame === value);
    selectedKeys = extend ? has ? selectedKeys.filter((item) => item.track !== track || item.frame !== value)
      : [...selectedKeys, { track, frame: value }] : [{ track, frame: value }];
    const target = shot.tracks.find((item) => item.id === track)?.target;
    if (target) select(target);
    seek(value);
  }
  function movableKeys(choices = selectedKeys) {
    return choices.filter((item) => {
      const track = shot.tracks.find((candidate) => candidate.id === item.track);
      return track?.keys.some((key) => key.frame === item.frame) &&
        !shot.layers.find((layer) => layer.id === track.target)?.locked;
    });
  }
  function moveKeys(delta: number, choices = selectedKeys) {
    const keys = movableKeys(choices);
    if (!keys.length) return;
    delta = clamp(delta, -Math.min(...keys.map((key) => key.frame)), shot.frames - 1 - Math.max(...keys.map((key) => key.frame)));
    if (!delta) return;
    commit((_, scene) => {
      for (const track of scene.tracks) {
        const frames = new Set(keys.filter((key) => key.track === track.id).map((key) => key.frame));
        if (!frames.size) continue;
        const moved = track.keys.filter((key) => frames.has(key.frame)).map((key) => ({ ...key, frame: key.frame + delta }));
        track.keys = [...track.keys.filter((key) => !frames.has(key.frame) && !moved.some((item) => item.frame === key.frame)), ...moved]
          .sort((a, b) => a.frame - b.frame);
      }
    });
    selectedKeys = keys.map((key) => ({ ...key, frame: key.frame + delta }));
    seek(selectedKeys[0].frame);
  }
  function removeKeys() {
    const keys = movableKeys();
    if (!keys.length) return;
    commit((_, scene) => {
      scene.tracks = scene.tracks.map((track) => ({ ...track, keys: track.keys.filter((key) =>
        !keys.some((item) => item.track === track.id && item.frame === key.frame)) })).filter((track) => track.keys.length);
    });
    selectedKeys = [];
  }
  function copyKeys() {
    const keys = selectedKeys;
    const start = Math.min(...keys.map((key) => key.frame));
    keyClipboard = keys.flatMap((item) => {
      const track = shot.tracks.find((track) => track.id === item.track);
      const key = track?.keys.find((key) => key.frame === item.frame);
      return track && key ? [{ target: track.target, property: track.property, value: key.value, offset: key.frame - start }] : [];
    });
    if (keyClipboard.length) status(keyClipboard.length + ' keyframe(s) copied');
  }
  function pasteKeys() {
    if (!keyClipboard.length) return;
    const keys = keyClipboard.filter((item) => frame + item.offset < shot.frames &&
      (['camera', 'shot'].includes(item.target) || shot.layers.some((layer) => layer.id === item.target && !layer.locked)));
    if (!keys.length) return;
    commit((_, scene) => { for (const key of keys) keyframe(scene, key.target, key.property, frame + key.offset, key.value); });
    status(keys.length + ' keyframe(s) pasted');
  }
  function changeInterpolation(interpolation: Track['interpolation']) {
    const keys = movableKeys();
    if (keys.length) commit((_, scene) => scene.tracks.forEach((track) => {
      if (keys.some((key) => key.track === track.id)) track.interpolation = interpolation;
    }));
  }
  function animateRoute(id: string, start: number, duration: number) {
    const from = Math.round(start * fps(shot.rate)), to = Math.min(shot.frames - 1, Math.round((start + duration) * fps(shot.rate)));
    if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(from) || from < 0 || !Number.isFinite(to) || to <= from) { fail('Choose a reveal that fits within the shot.'); return; }
    commit((_, scene) => {
      scene.tracks = scene.tracks.filter((track) => track.target !== id || track.property !== 'reveal');
      drawOn(scene, scene.layers.find((layer) => layer.id === id)!, from, to);
    });
    status('Draw On applied');
  }
  function fade(id: string) {
    const to = Math.min(shot.frames - 1, frame + Math.round(fps(shot.rate)));
    if (to <= frame) { fail('Move the playhead earlier to add a fade.'); return; }
    commit((_, scene) => {
      keyframe(scene, id, 'opacity', frame, 0);
      keyframe(scene, id, 'opacity', to, 1);
    });
    status('One-second fade added');
  }
  function moveCamera(direction: 'in' | 'out') {
    if (shot.frames < 2) return;
    const end = shot.frames - 1;
    const scale = evaluated.camera.scale;
    commit((_, scene) => {
      scene.tracks = scene.tracks.filter((track) => track.target !== 'camera' || track.property !== 'scale');
      keyframe(scene, 'camera', 'scale', 0, scale);
      keyframe(scene, 'camera', 'scale', end, clamp(scale * (direction === 'in' ? 1.6 : .65), .025, 1000));
    });
    status('Camera move added');
  }
  function jump(id: string) {
    const ll = shot.layers.find((item) => item.id === id)?.points?.[0];
    if (ll) camera({ longitude: ll[0], latitude: ll[1] });
  }
  function stop() { playing = false; cancelAnimationFrame(rAF); }
  function seek(next: number) { stop(); frame = clamp(Math.round(next), 0, shot.frames - 1); }
  function toggle() {
    if (playing) { stop(); return; }
    if (frame < first || frame >= last) frame = first;
    const from = frame, begin = performance.now(), rate = fps(shot.rate);
    playing = true;
    const tick = (now: number) => {
      const next = from + Math.floor((now - begin) * rate / 1000);
      if (next > last && !loop) { frame = last; stop(); return; }
      frame = next > last ? first + (next - first) % (last - first + 1) : next;
      rAF = requestAnimationFrame(tick);
    };
    rAF = requestAnimationFrame(tick);
  }
  function setRange(start: number, end: number) { stop(); first = start; last = end; }

  function setTool(value: typeof tool) {
    menu = null; stop();
    tool = value; routeDraft = []; waypointDrag = undefined; insertingWaypoint = false;
    if (value === 'route') status('Click the map to add waypoints. Press Enter to finish.');
    if (value === 'marker') status('Click the map to place a geographic annotation.');
    if (value === 'pan') status('');
  }
  function finishRoute() {
    if (routeDraft.length < 2) { fail('Add at least two waypoints to finish the route.'); return; }
    addLayer(makeLayer('Expedition Route', 'route', {
      points: routeDraft, style: makeStyle({ color: '#f4b465', width: 2.6 })
    }));
    tool = 'pan'; routeDraft = []; status('Route created');
  }
  function editRoute() {
    if (!editableRoute) return;
    setTool('edit-route');
    editedRouteId = editableRoute.id;
    waypoint = 0;
    status('Drag a waypoint to move it, or select it to insert or delete a waypoint.');
  }
  function startWaypointDrag(event: PointerEvent, index: number) {
    if (event.button !== 0 || insertingWaypoint) return;
    event.stopPropagation();
    stop();
    waypoint = index;
    waypointDrag = { index, pointer: event.pointerId };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function deleteWaypoint() {
    if (!editingRoute?.points || editingRoute.points.length <= 2) return;
    const index = Math.min(waypoint, editingRoute.points.length - 1);
    const points = editingRoute.points.filter((_, at) => at !== index);
    patchLayer(editingRoute.id, { points });
    waypoint = Math.min(index, points.length - 1);
    insertingWaypoint = false;
  }
  function insertWaypoint(point: Coordinate) {
    if (!editingRoute?.points || editingRoute.points.length >= 50000) return;
    const points = [...editingRoute.points];
    waypoint = Math.min(waypoint + 1, points.length);
    points.splice(waypoint, 0, point);
    patchLayer(editingRoute.id, { points });
    insertingWaypoint = false;
    status('Waypoint inserted');
  }
  function pointAt(event: PointerEvent, scene = evaluated): Coordinate | null {
    const bounds = composition?.getBoundingClientRect();
    if (!bounds || !composition) return null;
    return renderer.view(scene, composition.clientWidth, composition.clientHeight).unproject([
      event.clientX - bounds.left - composition.clientLeft, event.clientY - bounds.top - composition.clientTop
    ]);
  }
  function mapDown(event: PointerEvent) {
    if (event.button !== 0 || modal) return;
    menu = null;
    if (editingRoute) {
      if (insertingWaypoint) {
        const point = pointAt(event);
        if (point) insertWaypoint(point);
      }
      return;
    }
    if (tool === 'edit-route') setTool('pan');
    if (tool !== 'pan') {
      const point = pointAt(event);
      if (!point) return;
      if (tool === 'route') routeDraft = [...routeDraft, point];
      else {
        addLayer(makeLayer('Location', 'marker', { points: [point], text: 'Location', style: makeStyle({ color: '#f4b465', size: 22 }) }));
        tool = 'pan'; status('Location added');
      }
      return;
    }
    stop();
    pan = { x: event.clientX, y: event.clientY, camera: structuredClone(evaluated.camera), pointer: event.pointerId };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function mapMove(event: PointerEvent) {
    const point = pointAt(event, previewCamera ? { ...evaluated, camera: previewCamera } : evaluated);
    coords = point;
    if (waypointDrag?.pointer === event.pointerId) {
      if (point && event.buttons === 1) waypointDrag = { ...waypointDrag, point };
      return;
    }
    if (pan?.pointer !== event.pointerId || Math.hypot(event.clientX - pan.x, event.clientY - pan.y) < 2) return;
    const box = composition!.getBoundingClientRect();
    const view = renderer.view({ ...evaluated, camera: pan.camera }, box.width, box.height);
    const next = view.unproject([box.width / 2 - (event.clientX - pan.x), box.height / 2 - (event.clientY - pan.y)]);
    if (next) previewCamera = { ...pan.camera, longitude: next[0], latitude: next[1] };
  }
  function mapUp(event: PointerEvent) {
    if (waypointDrag?.pointer === event.pointerId) {
      const drag = waypointDrag;
      waypointDrag = undefined;
      if (event.type === 'pointerup' && drag.point && editingRoute?.points) {
        patchLayer(editingRoute.id, { points: editingRoute.points.map((point, index) =>
          index === drag.index ? drag.point! : point) });
      }
      return;
    }
    if (pan?.pointer !== event.pointerId) return;
    if (event.type === 'pointerup' && previewCamera) camera({ longitude: previewCamera.longitude, latitude: previewCamera.latitude });
    else if (event.type === 'pointerup') {
      const box = composition!.getBoundingClientRect();
      const view = renderer.view(evaluated, box.width, box.height);
      const x = event.clientX - box.left, y = event.clientY - box.top;
      const hit = evaluated.layers.find((layer) => layer.visible && !layer.locked && layer.points?.some((ll) => {
        const [px, py] = view.project(ll);
        return Math.hypot(px - x, py - y) < 8;
      }));
      if (hit) select(hit.id, event.shiftKey);
    }
    pan = undefined; previewCamera = undefined;
  }
  let wheelTimeout: ReturnType<typeof setTimeout> | undefined;
  function wheel(event: WheelEvent) {
    if (tool !== 'pan') return;
    event.preventDefault(); stop();
    const current = previewCamera ?? evaluated.camera;
    previewCamera = { ...current, scale: clamp(current.scale * Math.exp(-clamp(event.deltaY, -250, 250) / 450), .025, 1000) };
    clearTimeout(wheelTimeout);
    wheelTimeout = setTimeout(() => { if (previewCamera && !pan) { camera({ scale: previewCamera.scale }); previewCamera = undefined; } }, 150);
  }
  function zoom(factor: number) { camera({ scale: clamp(evaluated.camera.scale * factor, .025, 1000) }); }
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (viewer?.requestFullscreen) await viewer.requestFullscreen();
      else showSidebars = !showSidebars;
    } catch { showSidebars = !showSidebars; }
  }
  function resize(event: PointerEvent, panel: 'left' | 'right' | 'timeline') {
    const el = event.currentTarget as HTMLElement;
    el.setPointerCapture(event.pointerId);
    const start = panel === 'right' ? rightWidth : panel === 'left' ? leftWidth : timelineHeight;
    const origin = panel === 'timeline' ? event.clientY : event.clientX;
    const move = (next: PointerEvent) => {
      const delta = (panel === 'timeline' ? next.clientY : next.clientX) - origin;
      if (panel === 'left') leftWidth = clamp(start + delta, 190, 355);
      else if (panel === 'right') rightWidth = clamp(start - delta, 232, 395);
      else timelineHeight = clamp(start - delta, 140, Math.min(430, window.innerHeight * .55));
    };
    const finish = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', finish); el.addEventListener('pointercancel', finish);
  }

  async function refreshCatalog() {
    catalogController?.abort();
    const controller = new AbortController();
    catalogController = controller;
    catalogLoading = true;
    try {
      const builtins = await loadCatalog(defaultCatalog, controller.signal);
      const endpoint = catalogURL.trim();
      if (endpoint) {
        try {
          const remote = await loadCatalog(endpoint, controller.signal);
          const combined = new Map(remote.map((entry) => [sourceKey(entry), entry]));
          for (const entry of builtins) combined.set(sourceKey(entry), entry);
          controller.signal.throwIfAborted();
          catalog = [...combined.values()];
          localStorage.setItem('boreal-catalog', endpoint);
        } catch (reason) { controller.signal.throwIfAborted(); catalog = builtins; fail(reason); }
      } else { catalog = builtins; localStorage.removeItem('boreal-catalog'); }
      bundled = builtins.map(sourceKey);
      const available = await cachedDatasets(catalog);
      controller.signal.throwIfAborted();
      installed = [...new Set([...bundled, ...available])];
    } catch (reason) { if (!controller.signal.aborted) fail(reason); }
    finally { if (!controller.signal.aborted) catalogLoading = false; }
  }
  async function addDataset(entry: CatalogEntry) {
    if (downloadController) return;
    const controller = new AbortController();
    const active = project.activeShot;
    downloadController = controller;
    downloadInfo = { name: entry.name, done: 0, total: entry.bytes };
    try {
      status('Loading ' + entry.name + '…');
      const data = await dataset(entry, { signal: controller.signal, progress: (done) => {
        downloadInfo = { name: entry.name, done, total: entry.bytes };
      } });
      controller.signal.throwIfAborted();
      installed = [...new Set([...bundled, ...await cachedDatasets(catalog)])];
      if (project.activeShot !== active) return;
      const series = data.type === 'GeographicSeries' ? data : undefined;
      const added = addLayer(makeLayer(entry.name, entry.kind, {
        source: { id: entry.id, version: entry.version },
        showObservationLabel: series ? true : undefined,
        style: makeStyle(entry.kind === 'fill' ? { fill: series ? '#a0dfed' : '#537180', fillOpacity: .8 } : {})
      }), series ? { series, attribution: entry.attribution } : undefined);
      if (added) status(entry.name + ' added · ' + entry.attribution);
    } catch (reason) {
      if (controller.signal.aborted) status('Dataset download cancelled');
      else fail(reason);
    } finally {
      downloadInfo = undefined;
      downloadController = undefined;
    }
  }
  async function clearRemoteCache() {
    try {
      await clearDatasetCache(catalog.filter((entry) => !bundled.includes(sourceKey(entry))));
      installed = [...bundled];
      status('Remote dataset cache cleared');
    } catch (reason) { fail(reason); }
  }
  async function importFile(file?: File) {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { fail('Imports are limited to 20 MiB.'); return; }
    try {
      const contents = await file.text();
      const name = (file.name.replace(/\.[^.]*$/, '') || 'Imported layer').slice(0, 160);
      if (file.name.toLowerCase().endsWith('.csv')) {
        const { data: rows, errors } = Papa.parse<string[]>(contents, { skipEmptyLines: 'greedy', delimiter: ',' });
        if (errors.length) throw new Error('Malformed CSV: ' + errors[0].message);
        const headers = (rows.shift() ?? []).map((part) => part.trim().toLowerCase());
        const lon = headers.findIndex((item) => ['lon', 'lng', 'longitude'].includes(item));
        const lat = headers.findIndex((item) => ['lat', 'latitude'].includes(item));
        if (lon < 0 || lat < 0) throw new Error('CSV requires longitude and latitude columns.');
        const points = rows.map((columns, i): Coordinate => {
          const x = Number(columns[lon]), y = Number(columns[lat]);
          if (!columns[lon]?.trim() || !columns[lat]?.trim() || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) {
            throw new Error('Invalid coordinate at CSV record ' + (i + 2));
          }
          return [x, y];
        });
        if (points.length < 2 || points.length > 50000) throw new Error('CSV route needs 2 to 50,000 valid points.');
        addLayer(makeLayer(name, 'route', { points, style: makeStyle({ color: '#f4b465', width: 2.6 }) }));
      } else {
        const data = geographicAsset.parse(JSON.parse(contents));
        if (data.type === 'GeographicSeries') {
          const added = addLayer(makeLayer(name, data.kind, {
            source: { id: 'import/' + uid(), version: '1' },
            style: makeStyle(data.kind === 'fill' ? { fill: '#a0dfed', fillOpacity: .8 } : {}),
            showObservationLabel: true
          }), { series: data, embed: true });
          if (added) status(name + ' imported');
          return;
        }
        const kinds = new Map<Layer['kind'], typeof data.features>();
        for (const feature of data.features) {
          if (!feature.geometry) continue;
          const type = feature.geometry.type;
          if (type === 'MultiPoint' && feature.geometry.type === 'MultiPoint') {
            const points = kinds.get('label') ?? [];
            for (const coordinates of feature.geometry.coordinates) points.push({ ...feature, geometry: { type: 'Point', coordinates } });
            kinds.set('label', points);
            continue;
          }
          const kind = type === 'Point' ? 'label' : type.includes('Polygon') ? 'fill' : 'line';
          const list = kinds.get(kind) ?? [];
          list.push(feature); kinds.set(kind, list);
        }
        if (!kinds.size) throw new Error('No supported features found in the file.');
        if (shot.layers.length + kinds.size > 500) throw new Error('Import would exceed the shot layer limit.');
        if ([...kinds.values()].some((features) => features.length > 100000)) throw new Error('Import would exceed the feature limit.');
        const layers: Layer[] = [];
        commit((draft, scene) => {
          for (const [kind, features] of kinds) {
            const reference = { id: 'import/' + uid(), version: '1' };
            draft.assets[sourceKey(reference)] = { ...data, features };
            layers.push(makeLayer(kinds.size > 1 ? (name + ' · ' + kind).slice(0, 160) : name, kind, { source: reference }));
          }
          scene.layers.unshift(...layers);
        });
        selection = [layers[0].id]; left = 'layers';
      }
      status(name + ' imported');
    } catch (reason) { fail(reason); }
  }
  function savePreset() {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    const next = { name: trimmed, background: structuredClone(shot.background), styles: shot.layers.map((layer) =>
      ({ name: layer.name, kind: layer.kind, style: { ...layer.style } })) };
    customPresets = [...customPresets.filter((item) => item.name !== trimmed), next].slice(-20);
    try { localStorage.setItem('boreal-presets', JSON.stringify(customPresets)); } catch { fail('Unable to save presets to local storage.'); }
    presetName = '';
  }
  function openExport() {
    stop(); menu = null; modal = 'export'; error = '';
    if (pass && !shot.layers.some((layer) => layer.id === pass && layer.visible)) pass = '';
  }
  async function runExport(event: SubmitEvent) {
    event.preventDefault();
    if (exportBusy) return;
    if (missing.length || sourceLoading) { fail('Resolve missing geographic sources before exporting.'); return; }
    const controller = new AbortController();
    exportController = controller; exportBusy = true;
    error = '';
    try {
      const done = await exportShot({
        format, shot, sources, frame, first: range ? first : 0, last: range ? last : shot.frames - 1, pass: pass || undefined,
        signal: controller.signal, progress: (done, total, encoding) => { progress = { done, total, encoding }; }
      });
      if (done) { modal = null; status('Export complete'); }
    } catch (reason) {
      if (controller.signal.aborted) status('Export cancelled');
      else fail(reason);
    } finally { exportBusy = false; progress = undefined; exportController = undefined; }
  }
  function dismiss() { if (!exportBusy) modal = null; }
  function keyboard(event: KeyboardEvent) {
    const input = event.target as HTMLElement;
    if (event.key === 'Escape' && menu === 'layer') {
      event.preventDefault();
      menu = null;
      menuAnchor?.trigger.focus();
      return;
    }
    const fieldFocused = /INPUT|SELECT|TEXTAREA/.test(input.tagName) || input.isContentEditable;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === 's') {
      event.preventDefault();
      if (!modal) {
        if (fieldFocused) input.blur();
        void saveCurrent(event.shiftKey);
      }
      return;
    }
    if (modal || fieldFocused) return;
    if (mod && key === 'o') { event.preventDefault(); void openCurrent(); }
    else if (mod && key === 'z') { event.preventDefault(); history(!event.shiftKey); }
    else if (mod && key === 'y') { event.preventDefault(); history(false); }
    else if (mod && key === 'c' && selectedKeys.length) { event.preventDefault(); copyKeys(); }
    else if (mod && key === 'v' && keyClipboard.length) { event.preventDefault(); pasteKeys(); }
    else if (key === ' ' && input.tagName !== 'BUTTON') { event.preventDefault(); toggle(); }
    else if (key === 'arrowleft' || key === 'arrowright') { event.preventDefault(); seek(frame + (key === 'arrowleft' ? -1 : 1)); }
    else if (key === 'delete' || key === 'backspace') {
      event.preventDefault();
      if (tool === 'route') routeDraft = routeDraft.slice(0, -1);
      else if (editingRoute) deleteWaypoint();
      else if (selectedKeys.length) removeKeys();
      else layerAction('delete');
    } else if (key === 'enter' && tool === 'route' && input.tagName !== 'BUTTON') finishRoute();
    else if (key === 'escape') { if (tool !== 'pan') setTool('pan'); else { menu = null; selectedKeys = []; } }
  }
  function drop(event: DragEvent) {
    event.preventDefault();
    if (local) return;
    const file = event.dataTransfer?.files[0];
    if (file?.name.toLowerCase().endsWith('.boreal')) void fileOpen(file);
    else void importFile(file);
  }
  async function nativeDrop(path: string) {
    if (modal) return;
    if (path.toLowerCase().endsWith('.boreal')) {
      await openCurrent(path);
      return;
    }
    try { await importFile(await readNativeGeography(path)); }
    catch (reason) { fail(reason); }
  }
  function network() { online = navigator.onLine; }

  onMount(() => {
    local = desktop(); network();
    let disposed = false;
    let unlistenDrop: (() => void) | undefined;
    if (local) {
      void encoderStatus().then((result) => encoder = result.available).catch(() => encoder = false);
      void onNativeDrop((path) => { if (!disposed) void nativeDrop(path); }).then((unlisten) => {
        if (disposed) unlisten();
        else unlistenDrop = unlisten;
      }).catch(fail);
    }
    try {
      const recovery = localStorage.getItem(recoveryKey);
      if (recovery) {
        const stored = JSON.parse(recovery);
        pendingRecovery = typeof stored?.snapshot === 'string'
          ? { project: parseProject(stored.snapshot), path: typeof stored.path === 'string' ? stored.path : undefined }
          : { project: parseProject(recovery) };
      }
      recent = JSON.parse(localStorage.getItem('boreal-recent') ?? '[]');
      customPresets = JSON.parse(localStorage.getItem('boreal-presets') ?? '[]');
      catalogURL = localStorage.getItem('boreal-catalog') ?? '';
      dark = localStorage.getItem('boreal-theme') !== 'light';
      const layout = JSON.parse(localStorage.getItem(layoutKey) ?? '{}');
      if (typeof layout.showSidebars === 'boolean') showSidebars = layout.showSidebars;
      if (Number.isFinite(layout.leftWidth)) leftWidth = clamp(layout.leftWidth, 190, 355);
      if (Number.isFinite(layout.rightWidth)) rightWidth = clamp(layout.rightWidth, 232, 395);
      if (Number.isFinite(layout.timelineHeight)) timelineHeight = clamp(layout.timelineHeight, 140, Math.min(430, window.innerHeight * .55));
    } catch { /* ignore inaccessible or invalid local preferences */ }
    void refreshCatalog();
    const fonts = () => {
      if (canvas) {
        const context = canvas.getContext('2d');
        if (context) renderer.render(context, canvas.width, canvas.height, shot, frame);
      }
    };
    void document.fonts.load('500 16px "Inter Variable"').then(fonts);
    return () => { disposed = true; unlistenDrop?.(); stop(); clearTimeout(wheelTimeout); catalogController?.abort(); downloadController?.abort(); exportController?.abort(); };
  });
  $effect(() => {
    const layout = { leftWidth, rightWidth, timelineHeight, showSidebars };
    const timer = setTimeout(() => {
      try { localStorage.setItem(layoutKey, JSON.stringify(layout)); } catch { /* workspace preferences are optional */ }
    }, 250);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    const revision = project;
    const path = savedPath;
    if (!dirty) return;
    const timer = setTimeout(() => {
      try { localStorage.setItem(recoveryKey, JSON.stringify({ snapshot: serializeProject(revision), path })); autosaveError = false; }
      catch { autosaveError = true; }
    }, 650);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    sourceSignature;
    const entries = catalog;
    const currentShot = project.activeShot;
    const current = untrack(() => project);
    if (catalogLoading) return;
    let live = true;
    // Only rebuild vector paths when source identities or embedded assets change.
    const signature = current.id + currentShot + sourceSignature + JSON.stringify(entries.map((entry) => [entry.id, entry.version, entry.sha256, entry.url]));
    if (signature === loadedSignature && !untrack(() => missing.length)) return;
    sourceLoading = true;
    void resolveSources(current, entries, currentShot).then((result) => {
      if (!live) return;
      sources = result.sources; renderer = projectedRenderer(result.sources); missing = result.missing;
      sourceLoading = false; loadedSignature = signature;
    });
    return () => { live = false; };
  });
  let loadedSignature = '';
  $effect(() => {
    if (!viewer) return;
    const area = viewer;
    const observer = new ResizeObserver(() => viewSize = { width: area.clientWidth, height: area.clientHeight });
    observer.observe(area);
    return () => observer.disconnect();
  });
  $effect(() => {
    if (!composition) return;
    const element = composition;
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });
  $effect(() => {
    if (!canvas || canvasSize.width <= 0 || canvasSize.height <= 0) return;
    const dpi = Math.min(window.devicePixelRatio || 1, 2) * ({ Draft: .35, Half: .65, Full: 1 })[quality];
    const renderScale = Math.min(dpi, 5000 / Math.max(canvasSize.width, canvasSize.height));
    const width = Math.max(1, Math.round(canvasSize.width * renderScale));
    const height = Math.max(1, Math.round(canvasSize.height * renderScale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const camera = previewCamera;
    const scene = camera ? { ...evaluated, camera, tracks: [] } : shot;
    renderer.render(ctx, width, height, scene, frame, { draft: { route: editingRoute ? editingPoints : routeDraft } });
  });
  $effect(() => {
    if (tool === 'edit-route' && !editingRoute) setTool('pan');
  });
  $effect(() => {
    if (modal && dialog && !dialog.open) dialog.showModal();
    if (!modal && dialog?.open) dialog.close();
  });
</script>

<svelte:head>
  <title>Boreal Studio · Geographic Motion Design</title>
  <meta name="description" content="An Arctic-first editor for cinematic cartography and geographic motion graphics." />
  <link rel="icon" href={asset('boreal.png')} />
</svelte:head>
<svelte:window onkeydown={keyboard} onpointerdown={dismissLayerMenu} onresize={() => { if (menu === 'layer') menu = null; }} ononline={network} onoffline={network} />
<input type="file" accept=".boreal,application/json" hidden bind:this={fileInput} onchange={(e) => { void fileOpen(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
<input type="file" accept=".geojson,.json,.csv" hidden bind:this={importInput} onchange={(e) => { void importFile(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
<div class="studio" class:light={!dark} style:--timeline-height={timelineHeight + 'px'}>
  <header class="topbar">
    <div class="brand">
      <img src={asset('boreal.png')} alt="" width="33" height="33" />
      <span>Boreal<span class="brand-second"> Studio</span></span>
    </div>
    <div class="header-divider"></div>
    <div class="file-control">
      <button class="project-button" aria-haspopup="menu" aria-expanded={menu === 'file'} onclick={() => menu = menu === 'file' ? null : 'file'}>
        <span class="project-name">{project.name}</span>{#if dirty}<span class="unsaved" title="Unsaved changes"></span>{/if}<ChevronDown size={13} />
      </button>
      {#if menu === 'file'}
        <div class="menu top-menu" role="group" aria-label="Project actions">
          <button onclick={openNew}><FilePlus2 size={15} /> New project</button>
          <button onclick={() => openCurrent()}><FolderOpen size={15} /> Open project…</button>
          <button disabled={saving} onclick={() => saveCurrent()}><Save size={15} /> Save project</button>
          {#if local}<button disabled={saving} onclick={() => saveCurrent(true)}><Save size={15} /> Save as…</button>{/if}
          <label class="rename-project"><span>Project name</span><input value={project.name} maxlength="160" onchange={(e) => {
            const name = e.currentTarget.value.trim();
            if (name) commit((draft) => draft.name = name);
          }} /></label>
          <div class="menu-divider"></div>
          <button onclick={addShot}><Plus size={15} /> New shot</button>
          {#if recent.length}
            <div class="menu-divider"></div>
            <span class="menu-label">RECENT PROJECTS</span>
            {#each recent as path}<button class="recent-button" title={path} onclick={() => openCurrent(path)}><FolderOpen size={14} />{path.split(/[/\\]/).at(-1)}</button>{/each}
          {/if}
          <div class="menu-divider"></div>
          <span class="menu-label">EXAMPLE PROJECTS</span>
          <button onclick={() => example(arcticExpedition, 184)}><Clapperboard size={15} /> Arctic Expedition</button>
          <button onclick={() => example(alaskaLocator)}><Clapperboard size={15} /> Alaska Locator</button>
          <button onclick={() => example(arcticSeaIce)}><Clapperboard size={15} /> Arctic Sea Ice 2024</button>
          <button onclick={() => saveExample(arcticSeaIce)}><ArrowDownToLine size={15} /> Save Arctic Sea Ice copy…</button>
          <button onclick={() => saveExample(arcticExpedition)}><ArrowDownToLine size={15} /> Save Arctic Expedition copy…</button>
          {#if pendingRecovery}
            <div class="menu-divider"></div>
            <button onclick={restoreRecovery}><Undo2 size={15} /> Restore autosave</button>
          {/if}
        </div>
      {/if}
    </div>
    <ChevronRight size={13} class="breadcrumb-arrow" />
    <label class="shot-picker">
      <select aria-label="Active shot" value={shot.id} onchange={(e) => switchShot(e.currentTarget.value)}>
        {#each project.shots as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
      </select><ChevronDown size={12} />
    </label>
    <div class="header-divider mid-divider"></div>
    <div class="file-icons">
      <button class="icon" title="New project" aria-label="New project" onclick={openNew}><FilePlus2 size={16} /></button>
      <button class="icon" title="Open project" aria-label="Open project" onclick={() => openCurrent()}><FolderOpen size={16} /></button>
      <button class="icon" title="Save project" aria-label="Save project" disabled={saving} onclick={() => saveCurrent()}><Save size={16} /></button>
    </div>
    <div class="header-divider mid-divider"></div>
    <div class="history-buttons">
      <button class="icon" title="Undo" aria-label="Undo" disabled={!undo.length} onclick={() => history(true)}><Undo2 size={16} /></button>
      <button class="icon" title="Redo" aria-label="Redo" disabled={!redo.length} onclick={() => history(false)}><Redo2 size={16} /></button>
    </div>
    <div class="top-spacer"></div>
    <button class="icon panel-button" title="Toggle side panels" aria-label="Toggle side panels" aria-pressed={showSidebars} onclick={() => showSidebars = !showSidebars}><PanelLeft size={16} /></button>
    <button class="secondary preview-button" onclick={fullscreen}><Maximize size={14} /> Preview</button>
    <button class="primary export-button" onclick={openExport}><ArrowDownToLine size={16} /> Export</button>
  </header>

  <main class="workspace" class:focus-workspace={!showSidebars} style:--left-width={leftWidth + 'px'} style:--right-width={rightWidth + 'px'} ondragover={(e) => e.preventDefault()} ondrop={drop}>
    {#if showSidebars}
      <aside class="sidebar left-sidebar" aria-label="Layers and assets">
        <div class="panel-tabs">
          <button class:chosen={left === 'layers'} onclick={() => { left = 'layers'; menu = null; }}><Layers3 size={14} /> Layers</button>
          <button class:chosen={left === 'sources'} onclick={() => { left = 'sources'; menu = null; }}><Database size={13} /> Sources</button>
          <button class:chosen={left === 'assets'} onclick={() => { left = 'assets'; menu = null; }}><FolderOpen size={14} /> Assets</button>
        </div>
        {#if left === 'layers'}
          <div class="sidebar-content layer-stack">
            <div class="left-section"><span>SCENE LAYERS</span><button class="icon" title="Add layer" aria-label="Add layer" aria-expanded={menu === 'add'} onclick={() => menu = menu === 'add' ? null : 'add'}><Plus size={16} /></button>
              {#if menu === 'add'}
                <div class="menu layer-add" role="group" aria-label="Add a layer">
                  <button onclick={() => setTool('route')}><Route size={15} /> Draw route</button>
                  <button onclick={() => setTool('marker')}><MapPin size={15} /> Place annotation</button>
                  <button onclick={() => { left = 'sources'; menu = null; }}><Database size={15} /> Browse datasets</button>
                  <button onclick={() => { importInput.click(); menu = null; }}><FolderOpen size={15} /> Import geography…</button>
                  <button onclick={() => addLayer(makeLayer('Geographic labels', 'label'))}><MapPin size={15} /> Geographic labels</button>
                  <button onclick={() => addLayer(makeLayer('Graticule', 'grid', { style: makeStyle({ opacity: .35 }) }))}><Grid3X3 size={15} /> Graticule</button>
                  <button onclick={() => addLayer(makeLayer(shot.projection === 'EPSG:3031' ? 'Antarctic Circle' : 'Arctic Circle', 'circle', { style: makeStyle({ dash: true }) }))}><Circle size={15} /> Polar circle</button>
                  <button onclick={() => addLayer(makeLayer('Layer group', 'group'))}><FolderOpen size={15} /> Layer group</button>
                </div>
              {/if}
            </div>
            {#each shot.layers.filter((layer) => !layer.group) as layer (layer.id)}
              {@render layerRow(layer)}
              {#if layer.kind === 'group' && !inactiveGroups.includes(layer.id)}
                {#each shot.layers.filter((child) => child.group === layer.id) as child (child.id)}
                  {@render layerRow(child, true)}
                {/each}
              {/if}
            {/each}
            <div class="left-section object-section"><span>SCENE OBJECTS</span></div>
            <button class="layer-name object-row" class:layer-selected={selected === 'camera'} onclick={() => { select('camera'); selectedKeys = []; }}><Camera size={15} /><span>Camera</span><Diamond size={11} class="object-diamond" /></button>
            <button class="layer-name object-row" class:layer-selected={selected === 'shot'} onclick={() => { select('shot'); selectedKeys = []; }}><Clapperboard size={15} /><span>Composition</span></button>
          </div>
          <div class="left-bottom">
            <button class="icon" title="Move layer up" aria-label="Move layer up" disabled={!activeLayer || activeLayer.locked} onclick={() => reorder(selected, -1)}><ArrowUp size={15} /></button>
            <button class="icon" title="Move layer down" aria-label="Move layer down" disabled={!activeLayer || activeLayer.locked} onclick={() => reorder(selected, 1)}><ArrowDown size={15} /></button>
            <button class="icon" title="Layer actions" aria-label="Layer actions" disabled={!activeLayer} aria-expanded={menu === 'layer'} onclick={(event) => openLayerMenu(event)}><ChevronDown size={15} /></button>
            <button class="preset-link" onclick={() => { left = 'presets'; menu = null; }}>Style presets <ChevronRight size={13} /></button>
          </div>
        {:else if left === 'sources'}
          <div class="sidebar-content library">
            <h2>Geographic sources</h2>
            <input aria-label="Search datasets" placeholder="Search datasets…" bind:value={search} />
            {#if catalogLoading}<p class="muted">Loading catalog…</p>{/if}
            {#each catalog.filter((entry) => (entry.name + ' ' + entry.category).toLowerCase().includes(search.toLowerCase())) as entry (sourceKey(entry))}
              <div class="source-item">
                <div><strong>{entry.name}</strong><span>{entry.category} · {entry.scale} · {entry.version}{entry.temporal ? ' · Time series' : ''}</span><span>{entry.coverage} · {Math.ceil(entry.bytes / 1024)} KB · {installed.includes(sourceKey(entry)) ? 'Available offline' : 'Download'}</span><a href={entry.source} target="_blank" rel="noreferrer" title={entry.license}>{entry.attribution}</a></div>
                <button class="icon" title={'Add ' + entry.name} aria-label={'Add ' + entry.name} disabled={!!downloadInfo} onclick={() => addDataset(entry)}><Plus size={15} /></button>
              </div>
            {/each}
            {#if downloadInfo}
              <div class="export-progress"><span>{downloadInfo.name}</span><progress max={downloadInfo.total} value={downloadInfo.done}></progress>
                <button class="secondary" onclick={() => downloadController?.abort()}>Cancel download</button>
              </div>
            {/if}
            <form class="catalog-endpoint" onsubmit={(e) => { e.preventDefault(); void refreshCatalog(); }}>
              <label>Custom catalog URL<input type="url" placeholder="https://…/catalog.json" bind:value={catalogURL} /></label>
              <button class="secondary" type="submit">Load catalog</button>
            </form>
            {#if catalog.some((entry) => !bundled.includes(sourceKey(entry)))}
              <button class="secondary catalog-clear" disabled={!!downloadInfo} onclick={clearRemoteCache}>Clear remote cache</button>
            {/if}
          </div>
        {:else if left === 'assets'}
          <div class="sidebar-content library">
            <h2>Project assets</h2>
            <button class="secondary" onclick={() => importInput.click()}><FolderOpen size={14} /> Import geography…</button>
            <p class="muted">Drop a GeoJSON file, geographic series JSON, route CSV, or .boreal project into the workspace.</p>
            {#each shot.layers.filter((layer) => layer.source?.id.startsWith('import/') || layer.kind === 'route' || layer.kind === 'marker') as item (item.id)}
              <button class="asset-link" onclick={() => { select(item.id); left = 'layers'; }}><ChevronRight size={13} />{item.name}</button>
            {/each}
          </div>
        {:else}
          <div class="sidebar-content library">
            <h2>Style presets</h2>
            {#each Object.entries(presets) as [name, palette]}
              <button class="style-preset" onclick={() => { commit((_, scene) => applyPreset(scene, name as keyof typeof presets)); status(name + ' applied'); }}>
                <span class="palette">{#each [palette.land, palette.coast, palette.route] as color}<i style:background={color}></i>{/each}</span>{name}<ChevronRight size={13} />
              </button>
            {/each}
            {#each customPresets as preset (preset.name)}
              <button class="style-preset" onclick={() => commit((_, scene) => {
                scene.background = { ...preset.background };
                for (const layer of scene.layers) {
                  const style = preset.styles.find((style) => style.kind === layer.kind && style.name === layer.name) ?? preset.styles.find((style) => style.kind === layer.kind);
                  if (style && !layer.locked) layer.style = { ...style.style };
                }
              })}>{preset.name}<ChevronRight size={13} /></button>
            {/each}
            <form class="catalog-endpoint" onsubmit={(e) => { e.preventDefault(); savePreset(); }}>
              <label>Save current style<input maxlength="70" placeholder="Preset name" bind:value={presetName} /></label>
              <button class="secondary" type="submit">Save preset</button>
            </form>
          </div>
        {/if}
      </aside>
      <div class="split-handle split-left" role="presentation" onpointerdown={(e) => resize(e, 'left')}></div>
    {/if}

    <section class="viewport" aria-label="Map viewport">
      <div class="view-toolbar">
        <div class="view-label"><Globe2 size={15} /><span>Composition</span></div>
        <div class="view-options">
          <label class="view-select projection-select" title="Projection"><Globe2 size={13} />
            <select aria-label="Projection" value={shot.projection} onchange={(e) => setProjection(e.currentTarget.value as Projection)}>
              {#each Object.entries(projections) as [id, title]}<option value={id}>{title}</option>{/each}
            </select><ChevronDown size={12} />
          </label>
          <label class="view-select resolution-select">
            <select aria-label="Resolution preset" value={shot.width + 'x' + shot.height} onchange={(e) => {
              if (e.currentTarget.value === 'custom') { select('shot'); return; }
              const [width, height] = e.currentTarget.value.split('x').map(Number);
              if (width && height) updateShot({ width, height });
            }}>
              <option value="1280x720">720p</option><option value="1920x1080">1080p</option><option value="3840x2160">UHD 4K</option>
              <option value="4096x2160">DCI 4K</option><option value="7680x4320">8K</option><option value="1080x1080">Square</option>
              <option value="1080x1920">Vertical</option>
              <option value={['1280x720','1920x1080','3840x2160','4096x2160','7680x4320','1080x1080','1080x1920'].includes(shot.width + 'x' + shot.height) ? 'custom' : shot.width + 'x' + shot.height}>Custom</option>
            </select><ChevronDown size={12} />
          </label>
          <label class="view-select quality-select">
            <select aria-label="Preview quality" bind:value={quality}><option>Draft</option><option>Half</option><option>Full</option></select><ChevronDown size={12} />
          </label>
        </div>
      </div>
      <div class="viewer" bind:this={viewer}>
        <div class="view-scroll" class:actual={fit === 'actual'}>
          <div class="composition" class:checker class:drawing={tool !== 'pan'} class:panning={pan} bind:this={composition}
            style:width={canvasSize.width + 'px'} style:height={canvasSize.height + 'px'}
            role="application" aria-label="Interactive map canvas" onpointerdown={mapDown} onpointermove={mapMove} onpointerup={mapUp} onpointercancel={mapUp} onpointerleave={() => coords = null}>
            <canvas bind:this={canvas} aria-label="Projected map preview"></canvas>
            {#if editingRoute}
              {#each waypointPositions as [x, y], index}
                {#if x >= 0 && y >= 0 && x <= canvasSize.width - 2 && y <= canvasSize.height - 2}
                  <button class="waypoint-handle" class:chosen={waypoint === index}
                    aria-label={'Waypoint ' + (index + 1)} aria-pressed={waypoint === index}
                    style:left={x + 'px'} style:top={y + 'px'}
                    onpointerdown={(event) => startWaypointDrag(event, index)}
                    onclick={() => { if (!insertingWaypoint) waypoint = index; }}></button>
                {/if}
              {/each}
            {/if}
            {#if gridGuides}<div class="safe-guides"><span></span></div>{/if}
            <div class="crop crop-tl"></div><div class="crop crop-tr"></div><div class="crop crop-bl"></div><div class="crop crop-br"></div>
          </div>
        </div>
        <div class="map-tools">
          <button class="icon" class:active={tool === 'pan'} aria-label="Pan and select" title="Pan and select" onclick={() => setTool('pan')}><Hand size={16} /></button>
          <button class="icon" class:active={tool === 'route'} aria-label="Draw expedition route" title="Draw route" onclick={() => setTool('route')}><Route size={16} /></button>
          <button class="icon" class:active={tool === 'marker'} aria-label="Place annotation" title="Place annotation" onclick={() => setTool('marker')}><MapPin size={16} /></button>
          <span></span>
          <button class="icon" class:active={gridGuides} aria-pressed={gridGuides} aria-label="Safe area guides" title="Safe area guides" onclick={() => gridGuides = !gridGuides}><Crosshair size={16} /></button>
          <button class="icon" class:active={checker} aria-pressed={checker} aria-label="Transparency checkerboard" title="Transparency checkerboard" onclick={() => checker = !checker}><Grid3X3 size={16} /></button>
        </div>
        <div class="camera-tools">
          <button class="icon" title="Zoom in" aria-label="Zoom map in" onclick={() => zoom(1.2)}><Plus size={16} /></button>
          <button class="icon" title="Zoom out" aria-label="Zoom map out" onclick={() => zoom(1 / 1.2)}><Minus size={16} /></button>
          <button class="icon" title="Reset camera to projection overview" aria-label="Reset camera" onclick={() => camera(overview[shot.projection])}><Focus size={16} /></button>
        </div>
        {#if tool === 'route'}
          <div class="drawing-bar"><span>{routeDraft.length} waypoints</span><button class="secondary" onclick={() => setTool('pan')}>Cancel</button><button class="primary" disabled={routeDraft.length < 2} onclick={finishRoute}>Finish route</button></div>
        {:else if editingRoute}
          <div class="drawing-bar waypoint-toolbar">
            <span>Waypoint {Math.min(waypoint + 1, editingPoints.length)} of {editingPoints.length}</span>
            <button class="secondary" aria-pressed={insertingWaypoint} disabled={editingPoints.length >= 50000} onclick={() => {
              insertingWaypoint = !insertingWaypoint;
              if (insertingWaypoint) status('Click the map to insert a waypoint after the selection.');
            }}>{insertingWaypoint ? 'Cancel insert' : 'Insert after'}</button>
            <button class="secondary" disabled={editingPoints.length <= 2} onclick={deleteWaypoint}>Delete waypoint</button>
            <button class="primary" onclick={() => setTool('pan')}>Done</button>
          </div>
        {:else if sourceLoading}<div class="loading-map">Loading geography…</div>{/if}
      </div>
      <div class="view-footer">
        <button class="view-chip" title="Toggle fit or 1:1" onclick={() => fit = fit === 'fit' ? 'actual' : 'fit'}><Focus size={13} /> {fit === 'fit' ? 'Fit' : '1:1'} <ChevronDown size={11} /></button>
        <span class="coordinate"><Crosshair size={12} />
          {#if coords}{Math.abs(coords[1]).toFixed(2)}°{coords[1] < 0 ? 'S' : 'N'} &nbsp; {Math.abs(coords[0]).toFixed(2)}°{coords[0] < 0 ? 'W' : 'E'}
          {:else}{Math.abs(evaluated.camera.latitude).toFixed(2)}°{evaluated.camera.latitude < 0 ? 'S' : 'N'} &nbsp; {Math.abs(evaluated.camera.longitude).toFixed(2)}°{evaluated.camera.longitude < 0 ? 'W' : 'E'}{/if}
        </span>
        <span class="view-alpha"><span class="alpha-swatch"></span>{shot.background.type === 'transparent' ? 'Transparent' : shot.background.type === 'solid' ? 'Solid background' : 'Gradient'}</span>
      </div>
    </section>
    {#if showSidebars}
      <div class="split-handle split-right" role="presentation" onpointerdown={(e) => resize(e, 'right')}></div>
      <aside class="sidebar right-sidebar" aria-label="Inspector">
        <Inspector {shot} {evaluated} {selected} {frame} {autoKey} setAutoKey={() => autoKey = !autoKey} {camera} {applyStyle} {addKey}
          rename={(name) => { if (name.trim()) patchLayer(selected, { name: name.trim() }); }}
          annotation={(id, text) => patchLayer(id, { text })} {jump} drawOn={animateRoute} {fade} {updateShot} {moveCamera} {setGeographicTime} editRoute={editableRoute ? editRoute : undefined}
          series={selectedSeries} setObservationLabel={(value) => patchLayer(selected, { showObservationLabel: value })} />
      </aside>
    {/if}
  </main>

  <div class="timeline-container">
    <div class="timeline-grab" role="presentation" onpointerdown={(e) => resize(e, 'timeline')}></div>
    <Timeline {shot} {frame} {playing} {loop} {first} {last} {selectedKeys} {select} {seek} {toggle} toggleLoop={() => loop = !loop}
      {setRange} {selectKey} moveKeys={(delta) => moveKeys(delta)} moveKey={(track, frame, delta) => moveKeys(delta, [{ track, frame }])}
      interpolation={changeInterpolation} />
  </div>

  <footer class="statusbar">
    <span class="status-ready"><i class:warning={!!missing.length || !!error}></i>{sourceLoading ? 'Loading' : missing.length ? 'Missing sources' : 'Ready'}</span>
    <span class="status-divider"></span>
    <span class="status-connection">{online ? 'Local geography' : 'Offline'}</span>
    {#if autosaveError}<span class="status-error">Autosave storage unavailable</span>{/if}
    {#if pendingRecovery}<button class="recovery-button" onclick={restoreRecovery}>Restore autosave</button>{/if}
    <span class="status-message" class:status-error={error || missing.length} role="status">{error || (missing.length ? 'Missing: ' + missing.join(', ') : message)}</span>
    <span class="status-spacer"></span>
    <span class="status-projection">{shot.projection}</span><span class="status-divider"></span>
    <span class="status-resolution">{shot.width} × {shot.height} <span class="status-fps">· {Number(fps(shot.rate).toFixed(3))} fps</span></span>
    <span class="status-divider"></span><span class="status-renderer">Projected 2D</span>
    <button class="icon help-button" aria-label="Help and appearance" title="Help and appearance" onclick={() => menu = menu === 'help' ? null : 'help'}><CircleHelp size={14} /></button>
    {#if menu === 'help'}
      <div class="menu help-menu" role="group" aria-label="Help and appearance">
        <span class="menu-label">KEYBOARD SHORTCUTS</span>
        <span class="help-text">Space · Play / pause</span><span class="help-text">← → · Step a frame</span><span class="help-text">Enter · Finish route</span><span class="help-text">⌘ / Ctrl + S · Save</span>
        <div class="menu-divider"></div>
        <button onclick={() => { dark = !dark; menu = null; try { localStorage.setItem('boreal-theme', dark ? 'dark' : 'light'); } catch { /* theme remains active in this session */ } }}>{dark ? 'Use light theme' : 'Use dark theme'}</button>
      </div>
    {/if}
  </footer>

  {#if menu === 'layer'}
    <div class="menu layer-context" role="group" aria-label="Layer actions" bind:this={layerMenu}>
      {#if editableRoute}<button onclick={editRoute}><Route size={15} /> Edit waypoints</button>{/if}
      <button onclick={() => layerAction('duplicate')}>Duplicate</button>
      <button onclick={() => layerAction('group')}>Group selected</button>
      <button onclick={() => layerAction('ungroup')}>Ungroup selected</button>
      <button onclick={() => layerAction('delete')}>Delete selected</button>
    </div>
  {/if}
  <dialog bind:this={dialog} class="studio-dialog" oncancel={(e) => { e.preventDefault(); dismiss(); }}>
    {#if modal === 'new'}
      <form onsubmit={newProject}>
        <div class="dialog-heading"><div><h2>New project</h2><p>Starts with a 4K Arctic polar stereographic shot.</p></div><button type="button" class="icon" aria-label="Close" onclick={dismiss}><X size={17} /></button></div>
        <label class="dialog-field">Project name<input placeholder="Untitled Project" maxlength="160" bind:value={newName} /></label>
        <div class="dialog-actions"><button type="button" class="secondary" onclick={dismiss}>Cancel</button><button type="submit" class="primary">Create project</button></div>
      </form>
    {:else if modal === 'export'}
      <form onsubmit={runExport}>
        <div class="dialog-heading"><div><h2>Export composition</h2><p>{shot.name} · {shot.width} × {shot.height} · {Number(fps(shot.rate).toFixed(3))} fps</p></div><button type="button" class="icon" aria-label="Close" disabled={exportBusy} onclick={dismiss}><X size={17} /></button></div>
        <div class="dialog-fields">
          <label class="dialog-field">Format <select bind:value={format} aria-label="Export format" disabled={exportBusy}>
            <option value="png-sequence">{local ? 'PNG sequence' : 'PNG sequence (.zip)'}</option>
            <option value="png">PNG still (current frame)</option>
            <option value="prores4444" disabled={!encoder}>ProRes 4444 MOV</option><option value="h264" disabled={!encoder}>H.264 MP4</option>
          </select></label>
          <label class="dialog-field">Render pass <select bind:value={pass} disabled={exportBusy}><option value="">Full composition</option>
            {#each shot.layers.filter((layer) => layer.visible) as layer (layer.id)}<option value={layer.id}>{layer.name}</option>{/each}
          </select></label>
          {#if format !== 'png'}
            <label class="dialog-check"><input type="checkbox" bind:checked={range} disabled={exportBusy} /> Work area only <span>{range ? last - first + 1 : shot.frames} frames</span></label>
          {/if}
        </div>
        <p class="export-note">{format === 'h264' ? 'MP4 fills transparency with dark navy.' : pass || shot.background.type === 'transparent' ? 'Output preserves transparency where the scene is clear.' : 'Output includes the composition background.'}
          {#if !encoder}<br />Video codecs require the desktop app with FFmpeg and ffprobe.{/if}
        </p>
        {#if error}<p role="alert" class="dialog-error">{error}</p>{/if}
        {#if progress}
          <div class="export-progress"><span>{progress.encoding ? 'Finalizing export…' : 'Rendering frame ' + progress.done + ' / ' + progress.total}</span><progress value={progress.done} max={progress.total}></progress></div>
        {/if}
        <div class="dialog-actions">
          {#if exportBusy}<button class="secondary" type="button" onclick={() => exportController?.abort()}>Cancel export</button>
          {:else}<button class="secondary" type="button" onclick={dismiss}>Close</button><button class="primary" type="submit" disabled={sourceLoading || !!missing.length}><ArrowDownToLine size={15} /> Export</button>{/if}
        </div>
      </form>
    {/if}
  </dialog>
</div>

{#snippet layerRow(layer: Layer, child = false)}
  {@const Icon = typeIcon[layer.kind]}
  <div class="layer-row" role="group" aria-label={layer.name} class:layer-selected={selection.includes(layer.id)} class:layer-off={!layer.visible} class:child-layer={child}
    oncontextmenu={(event) => openLayerMenu(event, layer)}>
    <button class="icon visibility" aria-label={layer.visible ? 'Hide ' + layer.name : 'Show ' + layer.name} title={layer.visible ? 'Hide layer' : 'Show layer'} onclick={() => patchLayer(layer.id, { visible: !layer.visible })}>
      {#if layer.visible}<Eye size={14} />{:else}<EyeOff size={14} />{/if}
    </button>
    {#if layer.kind === 'group'}
      <button class="icon group-disclosure" title="Toggle group" aria-label="Toggle group" onclick={() => inactiveGroups = inactiveGroups.includes(layer.id) ? inactiveGroups.filter((id) => id !== layer.id) : [...inactiveGroups, layer.id]}>
        {#if inactiveGroups.includes(layer.id)}<ChevronRight size={13} />{:else}<ChevronDown size={13} />{/if}
      </button>
    {/if}
    <button class="layer-name" title={layer.name} onclick={(e) => { select(layer.id, e.shiftKey || e.metaKey || e.ctrlKey); selectedKeys = []; }}
      onkeydown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) void openLayerMenu(event, layer);
      }}>
      <Icon size={15} class={layer.kind === 'route' ? 'route-icon' : ''} />
      <span>{layer.name}</span>
    </button>
    {#if shot.tracks.some((track) => track.target === layer.id)}<Diamond size={10} class="layer-key" />{/if}
    <button class="icon layer-lock" class:locked={layer.locked} aria-label={(layer.locked ? 'Unlock ' : 'Lock ') + layer.name} title={layer.locked ? 'Unlock layer' : 'Lock layer'} onclick={() => patchLayer(layer.id, { locked: !layer.locked })}>
      {#if layer.locked}<LockKeyhole size={12} />{:else}<UnlockKeyhole size={12} />{/if}
    </button>
  </div>
{/snippet}
