<script lang="ts">
  import { Camera as CameraIcon, ChevronDown, Crosshair, Diamond, Layers3, SlidersHorizontal } from '@lucide/svelte';
  import { fps, timecode } from '../../../../packages/animation';
  import { observationAt, observationLabel } from '../../../../packages/geography/observations';
  import { frameRates, type GeographicSeries, type Camera, type Layer, type Property, type Shot, type Style } from '../../../../packages/scene';
  let {
    shot, evaluated, selected, frame, autoKey, setAutoKey, camera, applyStyle, addKey, rename, annotation, jump, drawOn, fade, updateShot, moveCamera, setGeographicTime, editRoute, series, setObservationLabel
  }: {
    shot: Shot; evaluated: Shot; selected: string; frame: number; autoKey: boolean;
    setAutoKey: () => void; camera: (properties: Partial<Camera>) => void;
    applyStyle: (id: string, properties: Partial<Style>) => void; addKey: (target: string, property: Property) => void;
    rename: (name: string) => void; annotation: (id: string, text: string) => void; jump: (id: string) => void;
    drawOn: (id: string, start: number, duration: number) => void; fade: (id: string) => void;
    updateShot: (values: Partial<Shot>) => void; moveCamera: (direction: 'in' | 'out') => void; setGeographicTime: (value: number) => void; editRoute?: () => void; series?: GeographicSeries; setObservationLabel: (visible: boolean) => void;
  } = $props();
  const rawLayer = $derived(shot.layers.find((item) => item.id === selected));
  const layer = $derived(evaluated.layers.find((item) => item.id === selected));
  const observation = $derived(series ? observationAt(series, evaluated.geographicTime) : undefined);
  let seconds = $state(10);
  let start = $state(.5);
  let tab = $state<'properties' | 'animation'>('properties');
  let customWidth = $state<number | undefined>(3840);
  let customHeight = $state<number | undefined>(2160);
  $effect(() => { customWidth = shot.width; customHeight = shot.height; });
  const keyed = (target: string, property: Property) => shot.tracks.some((track) =>
    track.target === target && track.property === property && track.keys.some((key) => key.frame === frame));
  const dimension = (value: number | undefined) => Math.max(64, Math.min(7680, Math.round(value ?? 1920)));
  const clampValue = (value: number, limit: { min: number; max: number }) => Math.max(limit.min, Math.min(limit.max, value));
  const cameraFields = [
    { name: 'Longitude', property: 'longitude', min: -180, max: 180, step: .01 },
    { name: 'Latitude', property: 'latitude', min: -90, max: 90, step: .01 },
    { name: 'Scale', property: 'scale', min: .025, max: 1000, step: .01 },
    { name: 'Bearing', property: 'bearing', min: -360, max: 360, step: .1 }
  ] as const;
  const numberStyle: { name: string; property: keyof Pick<Style, 'width' | 'size' | 'opacity' | 'fillOpacity' | 'reveal'>; min: number; max: number; step: number; kinds?: Layer['kind'][] }[] = [
    { name: 'Stroke width', property: 'width', min: 0, max: 50, step: .1, kinds: ['line', 'route', 'grid', 'circle'] },
    { name: 'Text size', property: 'size', min: 4, max: 120, step: 1, kinds: ['label', 'marker'] },
    { name: 'Opacity', property: 'opacity', min: 0, max: 1, step: .01 },
    { name: 'Fill opacity', property: 'fillOpacity', min: 0, max: 1, step: .01, kinds: ['fill'] },
    { name: 'Reveal', property: 'reveal', min: 0, max: 1, step: .01, kinds: ['route'] }
  ];
</script>

<div class="panel-tabs inspector-tabs">
  <button class:chosen={tab === 'properties'} onclick={() => tab = 'properties'}><SlidersHorizontal size={14} /> Inspector</button>
  <button class:chosen={tab === 'animation'} onclick={() => tab = 'animation'}><Diamond size={13} /> Animation</button>
</div>
<div class="inspector-scroll">
  <div class="inspector-heading">
    <span class="object-icon">
      {#if selected === 'camera'}<CameraIcon size={16} />{:else if layer}<Layers3 size={16} />{:else}<SlidersHorizontal size={16} />{/if}
    </span>
    <div><h2>{layer?.name ?? (selected === 'camera' ? 'Camera' : 'Composition')}</h2><p>{layer ? ({ route: 'Geodesic route', line: 'Vector line', marker: 'Geographic annotation', fill: 'Vector fill', label: 'Geographic text', grid: 'Geographic grid', circle: 'Latitude reference', group: 'Layer group' })[layer.kind] : selected === 'camera' ? 'Projected camera' : shot.name}</p></div>
    {#if layer && layer.kind !== 'group'}
      <button class="icon" title="Locate layer" aria-label="Locate layer" disabled={!layer.points?.length} onclick={() => jump(layer.id)}><Crosshair size={15} /></button>
    {/if}
  </div>
  {#if tab === 'properties'}
    {#if layer}
      {@const current = layer}
      <details open>
        <summary><ChevronDown size={13} /> Layer</summary>
        <div class="fields">
          <label class="field"><span>Name</span><input aria-label="Layer name" value={layer.name} disabled={layer.locked} maxlength="160" onchange={(e) => rename(e.currentTarget.value)} /></label>
          {#if layer.kind === 'marker'}
            <label class="field"><span>Label</span><input aria-label="Annotation text" value={layer.text ?? ''} disabled={layer.locked} maxlength="500" onchange={(e) => annotation(current.id, e.currentTarget.value)} /></label>
          {/if}
          {#if layer.kind === 'route'}<div class="field"><span>Waypoints</span><span class="field-value">{layer.points?.length}</span></div>
            {#if editRoute}<button class="secondary" onclick={editRoute}>Edit waypoints</button>{/if}
          {/if}
        </div>
      </details>
      {#if series}
        <details open>
          <summary><ChevronDown size={13} /> Observations</summary>
          <div class="fields">
            <div class="field"><span>Observation</span><span class="field-value">{observation ? observationLabel(observation) : 'No observation'}</span></div>
            <label class="field"><span>Label in render</span><input type="checkbox" checked={current.showObservationLabel ?? false}
              disabled={current.locked} onchange={(event) => setObservationLabel(event.currentTarget.checked)} /></label>
          </div>
        </details>
      {/if}
      <details open>
        <summary><ChevronDown size={13} /> Appearance</summary>
        <div class="fields">
          {#if current.kind !== 'group'}
            {@const name = current.kind === 'fill' ? 'Fill color' : current.kind === 'line' || current.kind === 'route' ? 'Stroke color' : 'Color'}
            {@const property = current.kind === 'fill' ? 'fill' : 'color'}
            <div class="field with-key">
              <label for="layer-color">{name}</label>
              <label class="color-field"><input id="layer-color" type="color" value={current.style[property]} disabled={current.locked} onchange={(e) => applyStyle(current.id, { [property]: e.currentTarget.value })} /><span>{current.style[property].toUpperCase()}</span></label>
              <button class="icon key-icon" class:keyed={keyed(current.id, property)} title={'Keyframe ' + name.toLowerCase()} aria-label={'Keyframe ' + name.toLowerCase()} disabled={current.locked} onclick={() => addKey(current.id, property)}><Diamond size={13} /></button>
            </div>
          {/if}
          {#each numberStyle.filter((field) => !field.kinds || field.kinds.includes(current.kind)) as field}
            <div class="field with-key">
              <label for={'style-' + field.property}>{field.name}</label>
              <input id={'style-' + field.property} type="number" value={Number(current.style[field.property].toFixed(2))} step={field.step} min={field.min} max={field.max} disabled={current.locked}
                onchange={(e) => { if (Number.isFinite(e.currentTarget.valueAsNumber)) applyStyle(current.id, { [field.property]: clampValue(e.currentTarget.valueAsNumber, field) }); }} />
              <button class="icon key-icon" class:keyed={keyed(current.id, field.property)} title={'Keyframe ' + field.name.toLowerCase()} aria-label={'Keyframe ' + field.name.toLowerCase()} disabled={current.locked} onclick={() => addKey(current.id, field.property)}><Diamond size={13} /></button>
            </div>
          {/each}
          {#if ['route', 'line', 'circle', 'grid'].includes(current.kind)}
            <label class="field"><span>Dashed line</span><input type="checkbox" checked={current.style.dash} disabled={current.locked} onchange={(e) => applyStyle(current.id, { dash: e.currentTarget.checked })} /></label>
          {/if}
          {#if ['route', 'label', 'marker'].includes(current.kind)}
            <label class="field"><span>Halo</span><input type="checkbox" checked={current.style.halo} disabled={current.locked} onchange={(e) => applyStyle(current.id, { halo: e.currentTarget.checked })} /></label>
          {/if}
        </div>
      </details>
    {:else if selected === 'camera'}
      <details open>
        <summary><ChevronDown size={13} /> Transform</summary>
        <div class="fields">
          {#each cameraFields as field}
            <div class="field with-key">
              <label for={'camera-' + field.property}>{field.name}</label>
              <input id={'camera-' + field.property} type="number" value={Number(evaluated.camera[field.property].toFixed(3))} step={field.step} min={field.min} max={field.max}
                onchange={(e) => { if (Number.isFinite(e.currentTarget.valueAsNumber)) camera({ [field.property]: clampValue(e.currentTarget.valueAsNumber, field) }); }} />
              <button class="icon key-icon" class:keyed={keyed('camera', field.property)} title={'Keyframe ' + field.name.toLowerCase()} aria-label={'Keyframe ' + field.name.toLowerCase()} onclick={() => addKey('camera', field.property)}><Diamond size={13} /></button>
            </div>
          {/each}
        </div>
      </details>
    {:else}
      <details open>
        <summary><ChevronDown size={13} /> Format</summary>
        <div class="fields">
          <label class="field"><span>Shot name</span><input aria-label="Shot name" value={shot.name} maxlength="160" onchange={(e) => { if (e.currentTarget.value.trim()) updateShot({ name: e.currentTarget.value.trim() }); }} /></label>
          <div class="field"><span>Projection</span><span class="field-value">{shot.projection}</span></div>
          <label class="field"><span>Frame rate</span><select aria-label="Frame rate" value={shot.rate.numerator + '/' + shot.rate.denominator} onchange={(e) => {
            const rate = frameRates.find((rate) => rate.numerator + '/' + rate.denominator === e.currentTarget.value)!;
            updateShot({ rate: { numerator: rate.numerator, denominator: rate.denominator } });
          }}>{#each frameRates as rate}<option value={rate.numerator + '/' + rate.denominator}>{rate.label} fps</option>{/each}</select></label>
          <label class="field"><span>Duration (s)</span><input type="number" min=".04" step=".1" aria-label="Duration (seconds)" value={Number((shot.frames / fps(shot.rate)).toFixed(3))} onchange={(e) => { if (Number.isFinite(e.currentTarget.valueAsNumber)) updateShot({ frames: Math.max(1, Math.min(36000, Math.round(e.currentTarget.valueAsNumber * fps(shot.rate)))) }); }} /></label>
          <label class="field"><span>Width</span><input type="number" min="64" max="7680" aria-label="Composition width" bind:value={customWidth} onchange={() => updateShot({ width: dimension(customWidth) })} /></label>
          <label class="field"><span>Height</span><input type="number" min="64" max="7680" aria-label="Composition height" bind:value={customHeight} onchange={() => updateShot({ height: dimension(customHeight) })} /></label>
        </div>
      </details>
      <details>
        <summary><ChevronDown size={13} /> Geographic time</summary>
        <div class="fields">
          <div class="field with-key">
            <label for="geo-time">Date (UTC)</label>
            <input id="geo-time" type="date" value={evaluated.geographicTime === undefined ? '' : new Date(evaluated.geographicTime).toISOString().slice(0, 10)}
              onchange={(e) => setGeographicTime(e.currentTarget.valueAsNumber)} />
            <button class="icon key-icon" class:keyed={keyed('shot', 'geographicTime')} disabled={evaluated.geographicTime === undefined}
              title="Keyframe geographic time" aria-label="Keyframe geographic time" onclick={() => addKey('shot', 'geographicTime')}><Diamond size={13} /></button>
          </div>
        </div>
      </details>
      <details open>
        <summary><ChevronDown size={13} /> Background</summary>
        <div class="fields">
          <label class="field"><span>Type</span><select aria-label="Composition background" value={shot.background.type} onchange={(e) => {
            const type = e.currentTarget.value;
            updateShot({ background: type === 'transparent' ? { type } : type === 'solid' ? { type, color: '#142a38' } : { type: 'gradient', color: '#233f4e', end: '#0c1824' } });
          }}><option value="transparent">Transparent</option><option value="solid">Solid</option><option value="gradient">Gradient</option></select></label>
          {#if shot.background.type !== 'transparent'}
            <label class="field"><span>Color</span><input type="color" value={shot.background.color} onchange={(e) => { if (shot.background.type !== 'transparent') updateShot({ background: { ...shot.background, color: e.currentTarget.value } }); }} /></label>
          {/if}
          {#if shot.background.type === 'gradient'}
            <label class="field"><span>End color</span><input type="color" value={shot.background.end} onchange={(e) => { if (shot.background.type === 'gradient') updateShot({ background: { ...shot.background, end: e.currentTarget.value } }); }} /></label>
          {/if}
        </div>
      </details>
    {/if}
  {/if}
  {#if tab === 'animation' || layer?.kind === 'route'}
    <details open>
      <summary><ChevronDown size={13} /> Animation</summary>
      <div class="fields animation-fields">
        <label class="field"><span>Auto-keyframe</span><input type="checkbox" role="switch" checked={autoKey} onchange={setAutoKey} /></label>
        {#if layer?.kind === 'route'}
          {@const route = layer}
          <label class="field"><span>Start (s)</span><input aria-label="Route start" type="number" min="0" step=".1" bind:value={start} /></label>
          <label class="field"><span>Duration (s)</span><input aria-label="Route duration" type="number" min=".1" step=".1" bind:value={seconds} /></label>
          <button class="action-button" disabled={layer.locked} onclick={() => drawOn(route.id, start, seconds)}><Diamond size={13} /> Apply Draw On</button>
        {/if}
        {#if selected === 'camera'}
          <button class="action-button" onclick={() => moveCamera('in')}><Diamond size={13} /> Animate zoom in</button>
          <button class="action-button" onclick={() => moveCamera('out')}><Diamond size={13} /> Animate zoom out</button>
        {:else if rawLayer}
          {@const target = rawLayer}
          <button class="action-button" disabled={target.locked} onclick={() => fade(target.id)}><Diamond size={13} /> Apply fade in</button>
        {/if}
        <span class="field-value">Playhead {timecode(frame, shot.rate)}</span>
      </div>
    </details>
  {/if}
</div>
