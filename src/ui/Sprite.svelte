<script lang="ts">
  import type { Sprite } from './art';
  let { art }: { art: Sprite } = $props();
</script>

<span
  aria-hidden="true"
  class="engraving"
  style:background-image={`url("./art/${art.sheet}.webp")`}
  style:background-position={`${(art.index % 4) * 100 / 3}% ${Math.floor(art.index / 4) * 100 / 3}%`}
></span>

<style>
  .engraving {
    display: block;
    width: 100%;
    aspect-ratio: 1;
    background-size: 400% 400%;
    background-repeat: no-repeat;
    pointer-events: none;
  }
</style>
