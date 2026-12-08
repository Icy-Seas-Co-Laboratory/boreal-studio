<script lang="ts">
  import { ChevronDown, ChevronRight, Diamond, FastForward, Film, Flag, Minus, Pause, Play, Plus, Repeat2, Rewind, SkipBack, SkipForward } from '@lucide/svelte';
  import { fps, timecode } from '../../../../packages/animation';
  import type { Shot, Track } from '../../../../packages/scene';

  type Selected = { track: string; frame: number };
  let {
    shot, frame, playing, loop, first, last, selectedKeys, select, seek, toggle, toggleLoop, setRange, selectKey, moveKeys, moveKey, interpolation
  }: {
    shot: Shot; frame: number; playing: boolean; loop: boolean; first: number; last: number; selectedKeys: Selected[];
    select: (id: string) => void; seek: (frame: number) => void; toggle: () => void; toggleLoop: () => void;
    setRange: (first: number, last: number) => void; selectKey: (track: string, frame: number, extend: boolean) => void;
    moveKeys: (delta: number) => void; moveKey: (track: string, frame: number, delta: number) => void; interpolation: (mode: Track['interpolation']) => void;
  } = $props();
  let zoom = $state(1);
  let collapsed = $state<string[]>([]);
  let drag = $state<{ x: number; frame: number; track: string; span: number; pointer: number; delta: number; moveSelection: boolean }>();
  const targets = $derived([...new Set(shot.tracks.map((track) => track.target))].sort((left, right) =>
    (left === 'camera' ? -1 : shot.layers.findIndex((layer) => layer.id === left)) -
    (right === 'camera' ? -1 : shot.layers.findIndex((layer) => layer.id === right))
  ));
  type Row = { target: string; name: string; track: Track | null; child: boolean; group: boolean; tracks: Track[] };
  const rows = $derived(targets.flatMap<Row>((target) => {
    const tracks = shot.tracks.filter((track) => track.target === target);
    const name = target === 'camera' ? 'Camera' : target === 'shot' ? 'Geographic time' : shot.layers.find((layer) => layer.id === target)?.name ?? 'Layer';
    if (tracks.length === 1) return [{ target, name, track: tracks[0], child: false, group: false, tracks }];
    const parent = { target, name, track: null, child: false, group: true, tracks };
    if (collapsed.includes(target)) return [parent];
    return [parent, ...tracks.map((track) => ({ target, name: track.property, track, child: true, group: false, tracks: [track] }))];
  }));
  const frames = $derived([...new Set(shot.tracks.flatMap((track) => track.keys.map((key) => key.frame)))].sort((a, b) => a - b));
  const total = $derived(Math.max(1, shot.frames - 1));
  const tickSeconds = $derived(Math.max(1, Math.ceil(shot.frames / fps(shot.rate) / (9 * zoom))));
  const ticks = $derived(Array.from({ length: Math.min(100, Math.ceil(shot.frames / fps(shot.rate) / tickSeconds)) },
    (_, i) => ({ frame: Math.round(i * tickSeconds * fps(shot.rate)), name: String(i * tickSeconds).padStart(2, '0') + 's' })));
  const percent = (value: number) => 100 * value / total;
  const selection = $derived(shot.tracks.find((track) => track.id === selectedKeys[0]?.track));

  function scrub(event: PointerEvent) {
    const ruler = event.currentTarget as HTMLDivElement;
    const rect = ruler.getBoundingClientRect();
    seek(Math.round((event.clientX - rect.left) / rect.width * total));
  }
  function beginDrag(event: PointerEvent, track: string, value: number) {
    if (event.button !== 0) return;
    const element = event.currentTarget as HTMLButtonElement;
    const active = selectedKeys.some((key) => key.track === track && key.frame === value);
    const extend = event.shiftKey || event.metaKey || event.ctrlKey;
    if (extend || !active) selectKey(track, value, extend);
    if (extend && active) return;
    element.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, frame: value, track, span: element.parentElement!.getBoundingClientRect().width, pointer: event.pointerId, delta: 0, moveSelection: active || extend };
  }
  function finishDrag(event: PointerEvent) {
    if (drag?.pointer !== event.pointerId) return;
    if (drag.delta) {
      if (drag.moveSelection) moveKeys(drag.delta);
      else moveKey(drag.track, drag.frame, drag.delta);
    }
    drag = undefined;
  }
  function nearest(direction: number) {
    seek(direction < 0 ? frames.findLast((value) => value < frame) ?? 0 : frames.find((value) => value > frame) ?? total);
  }
</script>

<section class="timeline" aria-label="Animation timeline">
  <div class="transport">
    <div class="timeline-heading"><Film size={14} /> <span>Timeline</span><span class="separator"></span><span class="shot-title">{shot.name}</span></div>
    <div class="play-controls">
      <button class="icon" aria-label="First frame" title="First frame" onclick={() => seek(0)}><SkipBack size={15} /></button>
      <button class="icon" aria-label="Previous keyframe" title="Previous keyframe" onclick={() => nearest(-1)}><Rewind size={15} /></button>
      <button class="icon play" aria-label={playing ? 'Pause' : 'Play'} title="Play / pause (Space)" onclick={toggle}>
        {#if playing}<Pause size={16} fill="currentColor" />{:else}<Play size={16} fill="currentColor" />{/if}
      </button>
      <button class="icon" aria-label="Next keyframe" title="Next keyframe" onclick={() => nearest(1)}><FastForward size={15} /></button>
      <button class="icon" aria-label="Last frame" title="Last frame" onclick={() => seek(total)}><SkipForward size={15} /></button>
      <button class:active={loop} class="icon loop" aria-label="Loop playback" aria-pressed={loop} title="Loop playback" onclick={toggleLoop}><Repeat2 size={15} /></button>
    </div>
    <div class="timeline-tools">
      {#if selection}
        <select class="interpolation" aria-label="Keyframe interpolation" value={selection.interpolation} onchange={(e) => interpolation(e.currentTarget.value as Track['interpolation'])}>
          <option value="hold">Hold</option><option value="linear">Linear</option><option value="ease-in">Ease in</option><option value="ease-out">Ease out</option><option value="ease-in-out">Ease in/out</option>
        </select>
      {/if}
      <span class="timecode">{timecode(frame, shot.rate)}</span>
      <button class="icon" aria-label="Zoom timeline out" title="Zoom timeline out" disabled={zoom === 1} onclick={() => zoom = Math.max(1, zoom - .5)}><Minus size={14} /></button>
      <button class="icon" aria-label="Zoom timeline in" title="Zoom timeline in" disabled={zoom === 4} onclick={() => zoom = Math.min(4, zoom + .5)}><Plus size={14} /></button>
    </div>
  </div>
  <div class="track-scroll">
    <div class="ruler-row">
      <div class="track-title"><span>TRACKS</span>
        <div class="work-buttons">
          <button class="icon" title="Set work area start at playhead" aria-label="Set work area start" onclick={() => setRange(Math.min(frame, last), last)}><Flag size={12} /></button>
          <button class="icon" title="Set work area end at playhead" aria-label="Set work area end" onclick={() => setRange(first, Math.max(frame, first))}><Flag size={12} style="transform:scaleX(-1)" /></button>
          <button class="icon range-reset" title="Reset work area" aria-label="Reset work area" onclick={() => setRange(0, total)}>↺</button>
        </div>
      </div>
      <div class="track-area" style:width={'calc((100% - 190px) * ' + zoom + ')'}>
        <div class="ruler" role="slider" aria-label="Playhead" aria-valuemin={0} aria-valuemax={total} aria-valuenow={frame} tabindex="0"
          onpointerdown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }}
          onpointermove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e); }}
          onkeydown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); seek(frame + (e.key === 'ArrowLeft' ? -1 : 1)); } }}>
          {#each ticks as tick}<span class="tick" style:left={percent(tick.frame) + '%'}>{tick.name}</span>{/each}
          <div class="work-area" style:left={percent(first) + '%'} style:right={(100 - percent(last)) + '%'}></div>
          <span class="ruler-head" style:left={percent(frame) + '%'}></span>
        </div>
      </div>
    </div>
    {#each rows as row (row.track?.id ?? row.target)}
      <div class="track-row">
        <button class="track-label" class:child={row.child} onclick={() => { if (row.group) collapsed = collapsed.includes(row.target) ? collapsed.filter((target) => target !== row.target) : [...collapsed, row.target]; select(row.target); }}>
          {#if row.group}{#if collapsed.includes(row.target)}<ChevronRight size={13} />{:else}<ChevronDown size={13} />{/if}{:else}<Diamond size={11} />{/if}
          {row.name}
        </button>
        <div class="key-area track-area" style:width={'calc((100% - 190px) * ' + zoom + ')'}>
          {#each ticks as tick}<span class="gridline" style:left={percent(tick.frame) + '%'}></span>{/each}
          <span class="playhead" style:left={percent(frame) + '%'}></span>
          {#if row.track}
            {@const track = row.track}
            <span class="key-connector" style:left={percent(track.keys[0].frame) + '%'} style:right={(100 - percent(track.keys.at(-1)!.frame)) + '%'}></span>
            {#each track.keys as key (key.frame)}
              {@const selected = selectedKeys.some((item) => item.track === track.id && item.frame === key.frame)}
              {@const moving = drag && ((track.id === drag.track && key.frame === drag.frame) || (drag.moveSelection && selected))}
              <button class="key" class:selected style:left={percent(Math.max(0, Math.min(total, key.frame + (moving ? drag!.delta : 0)))) + '%'}
                aria-label={'Keyframe ' + row.name + ' at frame ' + key.frame} title={row.name + ' · ' + timecode(key.frame, shot.rate)}
                onclick={(e) => { if (e.detail === 0) selectKey(track.id, key.frame, e.shiftKey); }}
                onpointerdown={(e) => beginDrag(e, track.id, key.frame)} onpointerup={finishDrag} onpointercancel={() => drag = undefined}
                onpointermove={(e) => { if (drag?.pointer === e.pointerId) drag.delta = Math.round((e.clientX - drag.x) / drag.span * total); }}>
                <span></span>
              </button>
            {/each}
          {:else}
            {#each [...new Set(row.tracks.flatMap((track) => track.keys.map((key) => key.frame)))] as mark}
              <span class="key summary-key" style:left={percent(mark) + '%'}><span></span></span>
            {/each}
          {/if}
        </div>
      </div>
    {:else}
      <div class="timeline-empty">Add a keyframe in the inspector to create a track.</div>
    {/each}
  </div>
</section>
