<script lang="ts">
  import Sprite from './Sprite.svelte';
  import { foeArt, unitArt } from './art';
  import type { GameRuntime } from '../game';
  import type { GameView } from './viewModel';
  import { formatNumber } from '../engine/format';
  import { challengeBoss } from '../systems/descent';
  import { siphon } from '../systems/siphon';
  import { refresh } from './frame.svelte';
  import { feedback, floatText, toast } from './feedback.svelte';
  import Icon from './Icon.svelte';
  import SpellBar from './SpellBar.svelte';
  import { play } from './audio';

  let { runtime, view }: { runtime: GameRuntime; view: GameView } = $props();

  const art = $derived(foeArt(view.floor, view.enemyName, view.rift.active));
  const ranks = $derived.by(() => {
    const owned = view.minions.filter(m => m.owned > 0);
    if (owned.length === 0) return [];
    const count = Math.min(6, 1 + Math.floor(Math.log2(view.armySize)));
    return Array.from({ length: count }, (_, i) => owned[(owned.length - 1) - i % owned.length]!);
  });

  let hit = $state(false);
  let crit = $state(false);
  let hitTimer: ReturnType<typeof setTimeout> | undefined;

  function onSiphon() {
    const first = runtime.state.stats.totalKills === 0;
    const result = siphon(runtime.state);
    if (first && result.kills) toast('Your first warrior rises! Siphon gains +4 damage.', 3800);
    play(result.crit ? 'crit' : 'hit');
    if (result.crit) {
      crit = false;
      requestAnimationFrame(() => (crit = true));
      setTimeout(() => (crit = false), 260);
    }
    floatText(`${result.crit ? 'CRIT ' : ''}-${formatNumber(result.damage, view.notation)}`, result.kills > 0 || result.crit);
    if (result.kills) floatText(`+${formatNumber(result.bones, view.notation)} Bones`, true);
    hit = false;
    // Restart the hit animation on every click.
    requestAnimationFrame(() => {
      hit = true;
      clearTimeout(hitTimer);
      hitTimer = setTimeout(() => (hit = false), 160);
    });
    refresh();
  }

  function onChallenge() {
    challengeBoss(runtime.state);
    refresh();
  }
</script>

<section class="battle" class:in-rift={view.rift.active} class:boss={view.isBoss && !view.rift.active} class:crit-pulse={crit}>
  <div class="landscape" style:--depth={Math.min(1, ((view.floor - 1) % 100) / 99)} style:background-image={`url("./art/world-${view.rift.active ? 7 : view.layerNumber - 1}.webp")`}>
    <div class="chapter">
      <span>{view.rift.active ? 'Abyssal Rift' : view.layerName}</span>
      <h2>{#if view.rift.active}Depth {view.rift.depth}{:else}Floor <span data-testid="floor">{view.floor}</span>{/if}</h2>
      {#if view.rift.active || view.isBoss}
        <div class="boss-timer">
          <div class="boss-timer-fill" style:width={`${view.rift.active ? view.rift.timePercent : view.bossTimerPercent}%`}></div>
          <span class="boss-timer-text"><Icon name="sands-of-time" size={14} /> {view.rift.active ? Math.ceil(view.rift.timeLeft) : view.bossTimeLeft.toFixed(1)}s</span>
        </div>
      {:else}
        <div class="kills" aria-label={`${view.killsOnFloor} of ${view.killsPerFloor} slain`}>
          {#each Array(view.killsPerFloor) as _, i}
            <span class="pip" class:pip-done={i < view.killsOnFloor}></span>
          {/each}
        </div>
      {/if}
    </div>

    <button class="strike" data-testid="siphon" aria-label={`Siphon ${view.rift.active ? 'Rift Horror' : view.enemyName}`} onclick={onSiphon}>
      {#key view.rift.active ? 'rift-' + view.rift.depth : view.enemyKey}
        <span class="foe" class:hit><Sprite {art} /></span>
        {#if view.armySize > 0}<span class="essence-trail"></span>{/if}
      {/key}
      <span class="legion" aria-hidden="true">
        {#each ranks as unit, i}
          <span class="fighter" class:flank={i % 2 === 1 && ranks.length >= 3} class:elite-unit={unit.rank >= 2} class:ascended-unit={unit.rank >= 4}
            style:--i={i} style:--step={ranks.length >= 3 ? Math.floor(i/2) : i} style:--scale={1 - i * 0.07}>
            <Sprite art={unitArt(unit.id, unit.rank)} />
          </span>
        {/each}
        {#if ranks.length}<span class="bolt"></span>{/if}
      </span>
      {#each feedback.floats as f (f.id)}
        <span class="float" class:float-crit={f.crit} style:--dx={`${f.dx}px`} aria-hidden="true">{f.text}</span>
      {/each}
      <span class="battle-info">
        <span class="foe-title">{view.rift.active ? 'Rift Horror' : view.enemyName}</span>
        <span class="hpbar">
          <span class="hpfill" style:width={`${view.rift.active ? view.rift.hpPercent : view.hpPercent}%`}></span>
          <span class="hptext">{view.rift.active ? view.rift.enemyHp : view.enemyHp} / {view.rift.active ? view.rift.enemyMaxHp : view.enemyMaxHp}</span>
        </span>
        <span class="strike-label"><Icon name="skeletal-hand" size={19} /> Siphon <span>· {view.clickDamage} damage</span> <kbd>Space</kbd></span>
      </span>
    </button>
  </div>
  <SpellBar {runtime} {view} />
  {#if view.canChallenge && !view.rift.active}
    <div class="retry">
      <span class:ready={view.ready}>Farming · {view.guardianDps} guardian DPS · ~{view.requiredDps} needed</span>
      <button class="challenge" onclick={onChallenge} data-testid="challenge">Challenge {view.depth.nextGuardian.name}</button>
    </div>
  {/if}
  {#if view.hazard && !view.rift.active}
    <p class="hazard">{view.hazard}
      {#if view.hazardStrength === 0} Cancelled.{:else if view.hazardStrength < 1} Weakened to {Math.round(view.hazardStrength * 100)}%.{/if}
      {#if view.regenPercent} Heals {view.regenPercent}%/s.{/if}
    </p>
  {/if}
</section>
