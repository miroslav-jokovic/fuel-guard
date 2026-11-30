<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from "vue";
import { Chart, registerables, type ChartConfiguration } from "chart.js";
import { textScale } from "@/composables/useTextSize";

Chart.register(...registerables);

const props = defineProps<{ config: ChartConfiguration; height?: number }>();

/**
 * Heights are given at Compact in px and grow with the text size (TEXT-SIZE-PLAN.md D-TS3): the
 * card around the chart is rem and grows, and a 200 px plot inside a taller card with larger labels
 * would leave the lines squeezed into what the labels did not take.
 */
const boxHeight = computed(() => `${(props.height ?? 240) * textScale.value}px`);

const canvas = ref<HTMLCanvasElement | null>(null);
let chart: Chart | null = null;

function render() {
  if (!canvas.value) return;
  // Same chart type → update in place, so data changes animate instead of flashing a rebuild.
  const config = chart?.config as ChartConfiguration | undefined;
  if (chart && config && config.type === props.config.type) {
    config.data = props.config.data;
    if (props.config.options) config.options = props.config.options;
    chart.update();
    return;
  }
  chart?.destroy();
  // Text no caller styles (Chart.js's own 12 px default) follows the text size too.
  Chart.defaults.font.size = 12 * textScale.value;
  chart = new Chart(canvas.value, props.config);
}

/** A rebuild, not an update: Chart.js caches resolved fonts and measured label widths per chart. */
function rebuild() {
  chart?.destroy();
  chart = null;
  render();
}

onMounted(render);
watch(() => props.config, render, { deep: true });
watch(textScale, rebuild);
onBeforeUnmount(() => chart?.destroy());
</script>

<template>
  <div :style="{ height: boxHeight }">
    <canvas ref="canvas" />
  </div>
</template>
