<script lang="ts">
  import type { GameView } from './viewModel';
  import Icon from './Icon.svelte';

  let { view }: { view: GameView } = $props();
</script>

<section class="panel path">
  <h2 class="panel-title"><Icon name="scroll-unfurled" size={22} /> The Path Ahead</h2>
  {#if view.goals.length > 0}
    <ul class="goals">
      {#each view.goals as g (g.id)}
        <li>
          <span class="goal-name">{g.goal}</span>
          <span class="goal-req">{g.requirement}</span>
          <span class="req-bar"><span style:width={`${g.ratio * 100}%`}></span></span>
        </li>
      {/each}
    </ul>
  {/if}

  {#if view.floor <= 10 && !view.trophies.length}
    <div class="first-reward">
      <Icon name="knapsack" size={32} />
      <div><strong>Defeat Morrow</strong><br />Claim your first relic on floor 10.</div>
    </div>
    <p class="epitaph">He kept the graves. Now he keeps the gate.</p>
  {:else}
    <p class="muted">Deepest ever · {view.phylactery.bestFloor}</p>
  {/if}
</section>
