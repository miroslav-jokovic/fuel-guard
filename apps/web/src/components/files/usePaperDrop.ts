import { ref } from "vue";
import { useUploadDocument } from "@/composables/useCompliance";
import { useToastStore } from "@/stores/toast";
import type { DropItem } from "@/composables/useFileDropItems";
import type { FileSubject } from "./fileSubject";

/**
 * A scan dropped on ONE paper card (DRIVER-PAGE-REDESIGN-PLAN §5). The card already says what the
 * scan proves, so this skips `DocumentDropCard`'s "What does it prove?" step and uploads it as that
 * item's evidence kind — then the caller opens the requirement drawer CITING the upload, because
 * filing the scan is half the job: the item counts once its dates are recorded (D-DQ10).
 *
 * Only an item in `items` can be dropped on — the same list the drop card offers, which already
 * leaves out the restricted kinds this reader may not file (D-DQ15). A card for any other item draws
 * no drop target, so this refusal is a guard, not a path.
 */
export function usePaperDrop(subject: () => FileSubject, items: () => readonly DropItem[]) {
  const upload = useUploadDocument();
  const toast = useToastStore();
  const uploadingKey = ref<string | null>(null);

  async function dropPaper({ key, file }: { key: string; file: File }): Promise<{ documentId: string; name: string; key: string } | null> {
    const item = items().find((i) => i.key === key);
    const s = subject();
    // An office person keeps no scans (0710); no file of theirs is drawn with cards.
    if (!item || s.type === "user") return null;
    uploadingKey.value = key;
    try {
      const res = await upload.mutateAsync({
        subjectType: s.type,
        subjectId: s.id,
        kind: item.evidenceKind as Parameters<typeof upload.mutateAsync>[0]["kind"],
        file,
      });
      toast.success("Document filed", `Now record the dates so the ${item.label.toLowerCase()} counts.`);
      return { documentId: res.documentId, name: file.name, key };
    } catch (e) {
      toast.error("Could not file the document", e instanceof Error ? e.message : undefined);
      return null;
    } finally {
      uploadingKey.value = null;
    }
  }

  return { uploadingKey, dropPaper };
}
