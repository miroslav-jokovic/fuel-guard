import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";
import { titlebarInsets, type TitlebarInsets } from "@/lib/titlebar";

/**
 * The installed window's title-bar geometry, live (D-WD35). `lib/titlebar.ts` has the rule and its
 * reasons; this is the listener. The browser fires `geometrychange` when the window is resized, when
 * the person switches between the app's title bar and the classic one from the window menu, and when
 * the buttons move — so the shell lays out again on each, and on nothing else.
 *
 * It also writes the band to `--wco-top` / `--wco-height` on the document root, because two of the
 * surfaces that must clear it are not inside the shell's element: the mobile sidebar drawer and
 * every `SlideOver` are portalled to `<body>`, and a custom property is the one thing they inherit
 * from the root.
 */
interface OverlayApi extends EventTarget {
  visible: boolean;
  getTitlebarAreaRect(): DOMRect;
}

export function useWindowControlsOverlay(): Ref<TitlebarInsets | null> {
  const insets = ref<TitlebarInsets | null>(null);
  const api = (typeof navigator !== "undefined" ? (navigator as Navigator & { windowControlsOverlay?: OverlayApi }).windowControlsOverlay : undefined) ?? null;

  function read(): void {
    insets.value = api ? titlebarInsets(api.visible, api.getTitlebarAreaRect(), window.innerWidth) : null;
    const root = document.documentElement.style;
    if (insets.value) {
      root.setProperty("--wco-top", `${insets.value.top}px`);
      root.setProperty("--wco-height", `${insets.value.height}px`);
    } else {
      root.removeProperty("--wco-top");
      root.removeProperty("--wco-height");
    }
  }

  onMounted(() => {
    if (!api) return;
    read();
    api.addEventListener("geometrychange", read);
  });
  onBeforeUnmount(() => api?.removeEventListener("geometrychange", read));
  return insets;
}
