import { describe, expect, it } from "vitest";
import { titlebarInsets, titlebarPadding } from "./titlebar";

describe("titlebarInsets — the installed window's buttons (D-WD35)", () => {
  it("answers nothing outside the overlay mode, so the shell keeps its classic layout", () => {
    expect(titlebarInsets(false, { x: 0, width: 1142, height: 33 }, 1280)).toBeNull();
    expect(titlebarInsets(true, null, 1280)).toBeNull();
    expect(titlebarInsets(true, { x: 0, width: 0, height: 0 }, 1280)).toBeNull();
  });

  it("on Windows moves the top row below the band, because Windows paints its buttons on a solid block the band tall", () => {
    // Edge at 100 %: 138 px of caption buttons, 33 px tall.
    expect(titlebarInsets(true, { x: 0, width: 1142, height: 33 }, 1280)).toEqual({ left: 0, right: 138, height: 33, top: 33 });
  });

  it("on a Mac moves the top row below the traffic lights on the left", () => {
    expect(titlebarInsets(true, { x: 78, width: 1202, height: 28 }, 1280)).toEqual({ left: 78, right: 0, height: 28, top: 28 });
  });
});

describe("titlebarPadding — the top bar's sides in the overlay mode", () => {
  it("asks nothing of the bar for Windows' buttons, which sit in the band above it", () => {
    expect(titlebarPadding({ left: 0, right: 138, height: 33, top: 33 }, 272, 32)).toEqual({ left: 32, right: 32 });
  });

  it("asks nothing of the bar for traffic lights the sidebar already covers", () => {
    expect(titlebarPadding({ left: 78, right: 0, height: 28, top: 28 }, 272, 32)).toEqual({ left: 32, right: 32 });
  });

  it("clears the traffic lights when no sidebar is beside the bar, or a collapsed one is narrower than they are", () => {
    expect(titlebarPadding({ left: 78, right: 0, height: 28, top: 28 }, 0, 16)).toEqual({ left: 86, right: 16 });
    expect(titlebarPadding({ left: 78, right: 0, height: 28, top: 28 }, 60, 32)).toEqual({ left: 32, right: 32 });
  });
});
