<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, onErrorCaptured, provide, ref, watch } from 'vue';
import { screenReadinessKey } from '../../composables/useScreenReadiness';
import { navigationDestination, navigationPending, navigationError, screenPending, screenError, screenBackground, screenBackgroundLayer } from '../../router/status';
import { observeScreenResources } from '../../utils/screen-resources';
import { reportResourceFailure } from '../../utils/resource-diagnostics';

const props = defineProps<{ destination: string; retainDuringNavigation?: boolean }>();
const emit = defineEmits<{ ready: [] }>();
const root = ref<HTMLElement>();
const ready = ref(false);
// Also cover a failed route import: the old page can remain mounted underneath
// the error screen, and must stay outside keyboard navigation until recovery.
const blocked = computed(() => !ready.value || navigationPending.value || screenPending.value || Boolean(navigationError.value || screenError.value));
const retain = computed(() => ready.value && props.retainDuringNavigation && navigationPending.value && !navigationError.value && !screenError.value);
let mounted = false;
let disposed = false;
const owner = Symbol('screen');
let active = true;
let failure: 'timeout' | 'application' | undefined;

function showFailure(kind: NonNullable<typeof failure>) {
  failure = kind;
  if (!isCurrent()) return;
  if (kind === 'timeout' && screenError.value) return;
  screenError.value = {
    kind,
    owner,
    message: kind === 'timeout'
      ? 'Загрузка занимает слишком много времени. Проверьте подключение и попробуйте снова.'
      : 'Ошибка приложения при открытии экрана. Попробуйте обновить страницу.',
  };
}
let resizeObserver: ResizeObserver | undefined;
let backgroundObserver: MutationObserver | undefined;
let pending = 0;
let version = 0;
let stopResources: (() => void) | undefined;
let timeout: ReturnType<typeof setTimeout>;
let resizeFrame = 0;
function resizeBackground() {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => { if (isCurrent() && !ready.value) background(); });
}

function isCurrent() { return active && !disposed && props.destination === navigationDestination.value; }
function focusMain() {
  if (!isCurrent() || document.activeElement !== document.body) return;
  const page = root.value?.querySelector('main');
  if (page) { page.tabIndex = -1; page.focus({ preventScroll: true }); }
}
function background() {
  const page = root.value?.querySelector('main');
  if (!page) return;
  const style = getComputedStyle(page);
  // Use the destination's actual background, including its SVG artwork. Warm
  // task pages put the radial glow in a separate, transformed background layer.
  const gradient = page.querySelector('[class$="-gradient"]');
  screenBackground.value = style.background;
  if (gradient) {
    const layer = getComputedStyle(gradient);
    const parent = gradient.parentElement!.getBoundingClientRect();
    const origin = page.getBoundingClientRect();
    screenBackgroundLayer.value = {
      position: 'absolute', background: layer.background,
      width: layer.width, height: layer.height,
      left: `${parent.left - origin.left + parseFloat(layer.left)}px`,
      top: `${parent.top - origin.top + parseFloat(layer.top)}px`,
      transform: layer.transform, transformOrigin: layer.transformOrigin,
    };
  } else screenBackgroundLayer.value = undefined;
}

async function check() {
  if (!mounted || pending || ready.value || failure === 'application' || !isCurrent()) return;
  const attempt = ++version;
  try {
    await nextTick();
    if (attempt !== version || pending || !isCurrent() || !root.value) return;
    // Only work explicitly tracked by the view gates visibility. Resource
    // diagnostics run independently of that transition.
    background();
    ready.value = true;
    try { stopResources = observeScreenResources(root.value); }
    catch { reportResourceFailure('screen', 'unexpected'); }
    window.removeEventListener('resize', resizeBackground);
    resizeObserver?.disconnect();
    backgroundObserver?.disconnect();
    if (screenError.value?.owner === owner && screenError.value.kind === 'timeout') {
      screenError.value = null;
    }
    failure = undefined;
    screenPending.value = false;
    clearTimeout(timeout);
    emit('ready');
    await nextTick();
    // The old screen is inert during navigation. Start reading the new page at
    // its main landmark once it is visible; let initial native dialogs keep focus.
    focusMain();
  } catch {
    if (attempt === version && isCurrent()) {
      reportResourceFailure('screen', 'unexpected', undefined, true);
      showFailure('application');
      clearTimeout(timeout);
    }
  }
}

// Redirecting back to the already-mounted page does not mount a new boundary.
// Restore its readiness after a cancelled/redirected navigation resets status.
watch([navigationPending, navigationDestination], () => {
  if (!isCurrent() || navigationPending.value) return;
  if (failure) showFailure(failure);
  if (ready.value) screenPending.value = false;
  else void check();
});
onErrorCaptured(() => {
  version++;
  clearTimeout(timeout);
  reportResourceFailure('screen', 'unexpected', undefined, true);
  showFailure('application');
  return false;
});

provide(screenReadinessKey, {
  ready,
  track<T>(work: Promise<T>): Promise<T> {
    if (ready.value || disposed) return work;
    pending++;
    version++;
    // Attach both handlers without creating an unhandled rejected promise.
    const settled = () => { pending--; void check(); };
    work.then(settled, settled);
    return work;
  },
});
onMounted(() => {
  mounted = true;
  if (isCurrent()) screenPending.value = true;
  window.addEventListener('resize', resizeBackground);
  resizeObserver = new ResizeObserver(resizeBackground);
  if (root.value) {
    resizeObserver.observe(root.value);
    // Task gradients receive their transform from their own ResizeObservers.
    // Mirror that final transform after Vue applies it, including font reflow.
    backgroundObserver = new MutationObserver(resizeBackground);
    backgroundObserver.observe(root.value, { subtree: true, attributes: true, childList: true, characterData: true });
  }
  timeout = setTimeout(() => {
    if (!ready.value && failure !== 'application') {
      if (isCurrent()) reportResourceFailure('screen', 'timeout', undefined, true);
      showFailure('timeout');
    }
  }, 30_000);
  void check();
});
onActivated(() => {
  active = true;
  if (failure && isCurrent()) showFailure(failure);
  if (!ready.value) { void check(); return; }
  if (!isCurrent()) return;
  screenPending.value = false;
  void nextTick(focusMain);
});
onDeactivated(() => { active = false; });
onBeforeUnmount(() => {
  disposed = true;
  if (screenError.value?.owner === owner) screenError.value = null;
  stopResources?.();
  clearTimeout(timeout);
  cancelAnimationFrame(resizeFrame);
  window.removeEventListener('resize', resizeBackground);
  resizeObserver?.disconnect();
  backgroundObserver?.disconnect();
});
</script>

<template>
  <div ref="root" class="screen-content" :class="{ 'screen-content-pending': blocked && !retain }" :inert="blocked">
    <slot />
  </div>
</template>

<style>
.screen-content { width: 100%; min-height: 100svh; }
.screen-content-pending { height: 100svh; overflow: clip; visibility: hidden; pointer-events: none; }
/* Explicit visibility on a child must not expose it before the whole screen. */
.screen-content-pending * { visibility: hidden !important; }
.screen-content-pending dialog[data-screen-dialog-pending] { display: block !important; }
/* Preserve layout when decorative artwork is missing. Informative images keep
   their native text alternative inside a neutral placeholder. */
img[data-screen-image-fallback] { background-color: var(--color-paper); color: var(--color-ink); }
img[data-screen-image-fallback][alt=""] { opacity: 0 !important; }
</style>
