import { defineComponent, h, shallowRef, type Component } from 'vue';
import { useScreenReadiness } from '../composables/useScreenReadiness';
import { reportNavigationFailure, reportResourceFailure } from './resource-diagnostics';
import AsyncLoadError from '../components/ui/AsyncLoadError.vue';

class ModuleTimeout extends Error {}
function loadWithTimeout(loader: () => Promise<{ default: Component }>) {
  return new Promise<{ default: Component }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ModuleTimeout()), 25_000);
    Promise.resolve().then(loader).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function asyncScreen(loader: () => Promise<{ default: Component }>, { decorative = false } = {}) {
  let module: Promise<{ default: Component }> | undefined;
  return defineComponent({
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      const { track } = useScreenReadiness();
      const screen = shallowRef<Component>();
      const failed = shallowRef(false);
      const work = (module ??= loadWithTimeout(loader)).then(result => {
        screen.value = result.default;
      }, error => {
        if (error instanceof ModuleTimeout) reportResourceFailure('module', 'timeout', undefined, !decorative);
        else if (decorative) reportResourceFailure('module', 'load');
        else reportNavigationFailure(error);
        module = undefined;
        failed.value = true;
      });
      if (!decorative) void track(work);
      return () => screen.value ? h(screen.value, attrs, slots) : failed.value && !decorative ? h(AsyncLoadError) : null;
    },
  });
}
