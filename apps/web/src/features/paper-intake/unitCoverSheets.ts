import { ref } from "vue";
import type { UnitCoverSheetRequest } from "@silvicom/shared";
import { fetchObjectUrl } from "@/lib/api";

/**
 * Print scan cover sheets for trucks, trailers or the Company (UNIT-PAPER-INTAKE-PLAN UPI2). Fetched as the
 * signed-in user and handed to the browser as a download, as the driver sheets are (`features/roster/
 * coverSheets.ts`) — the route is behind `requireAuth`, which a plain link would not carry.
 */
export function useUnitCoverSheets() {
  const printing = ref(false);
  async function print(body: Partial<UnitCoverSheetRequest>): Promise<void> {
    printing.value = true;
    try {
      const url = await fetchObjectUrl("/api/compliance/unit-cover-sheets", { method: "POST", body });
      const a = document.createElement("a");
      a.href = url;
      a.download = "unit-cover-sheets.pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      printing.value = false;
    }
  }
  return { printing, print };
}
