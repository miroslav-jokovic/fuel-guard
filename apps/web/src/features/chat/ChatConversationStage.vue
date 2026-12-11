<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";
import { computed, ref } from "vue";
import { chatTitle, type ChatConversationResponse, type ChatFileRef, type ChatMuteLevel } from "@silvicom/shared";
import { AppButton as BaseButton } from "@silvicom/ui";
import KebabMenu from "@/components/KebabMenu.vue";
import { mergeLines, type PendingLine } from "./useChat";
import ChatComposer from "./ChatComposer.vue";
import ChatMessageList from "./ChatMessageList.vue";
import { useChatFocusWalk } from "./chatFocusWalk";
import ChatStageHeader from "./ChatStageHeader.vue";
import ChatMuteItems from "./ChatMuteItems.vue";
import ChatFilesDialog from "./ChatFilesDialog.vue";
import ChatPinnedDialog from "./ChatPinnedDialog.vue";
import ChatCatchupDialog from "./ChatCatchupDialog.vue";
import { useChatCatchupOn } from "./useChatCatchup";
import { provideMentions } from "@/components/mentions/mentionNames";

/**
 * One open conversation (CH2; CHAT-REDESIGN-PLAN §4): its header, its log and its composer, filling
 * the stage. The newest page comes first; "Show earlier" asks the page's container for the one above
 * (CH6a). The log's rows, runs and day lines are `ChatMessageList`'s (D-CHATUI4).
 *
 * A line you sent that the server has not confirmed reads "Sending…"; one it refused keeps its text
 * with Retry, so nothing typed is ever lost (D-CHAT2's optimistic send). "Seen" appears after your
 * newest line in a direct conversation once the other person's read boundary has passed it — the
 * receipt dispatch asked for in 0096, now from `read_seq`.
 */
const props = defineProps<{
  data: ChatConversationResponse;
  viewerId: string;
  pending: PendingLine[];
  sending: boolean;
  /** The page above is being fetched, or could not be. */
  earlierLoading?: boolean;
  earlierFailed?: boolean;
  /** Where the "New" line goes (D-CHATUI6); null for nothing unread when it opened. */
  firstUnreadSeq?: number | null;
  /** CH8: the line a search result opened (`?line=`): brought into view, the pages above loaded to reach it. */
  focusId?: string | null;
  /** What a group is about (CH11, D-CHAT34), as its header's link; the page asks (`useChatThreadAbout`). */
  about?: { label: string; to: RouteLocationRaw } | null;
}>();
const emit = defineEmits<{
  send: [body: string, files: ChatFileRef[]];
  retry: [line: PendingLine];
  edit: [messageId: string, body: string];
  remove: [messageId: string];
  back: [];
  earlier: [];
  mute: [level: ChatMuteLevel];
  search: [];
}>();

const walk = useChatFocusWalk(
  computed(() => props.focusId),
  { beforeSeq: computed(() => props.data.before_seq), loading: computed(() => props.earlierLoading ?? false), failed: computed(() => props.earlierFailed ?? false) },
  () => emit("earlier"),
);
const lines = computed(() => mergeLines(props.data.messages, props.pending, props.data.conversation.thread_id));
// Up from the empty composer goes into the log; Down past its newest line comes back (D-CHATUI16).
const log = ref<InstanceType<typeof ChatMessageList> | null>(null);
const composer = ref<InstanceType<typeof ChatComposer> | null>(null);
const title = computed(() => chatTitle(props.data.conversation));
const direct = computed(() => props.data.conversation.kind === "direct");
const others = computed(() => props.data.members.filter((m) => m.user_id !== props.viewerId));
const subtitle = computed(() => (direct.value ? null : others.value.map((m) => m.name ?? "Someone").join(", ")));
const viewerName = computed(() => props.data.members.find((m) => m.user_id === props.viewerId)?.name ?? "You");

// The `@` list: the people in it (Q-CHAT20 (a)). Adding somebody to a group is the header's act, not
// the composer's, so nobody outside it is offered.
provideMentions({
  candidates: computed(() => others.value.map((m) => ({ user_id: m.user_id, name: m.name ?? "Someone", member: true }))),
  addLabel: computed(() => null),
  add: async () => false,
});

/** The other side's furthest read position, for "Seen" after your newest line in a direct conversation. */
const othersReadSeq = computed(() => Math.max(0, ...others.value.map((m) => m.read_seq)));
const myLastSeq = computed(() => {
  const mine = props.data.messages.filter((m) => m.sender_user_id === props.viewerId);
  return mine.length ? mine[mine.length - 1]!.seq : null;
});
const seenSeq = computed(() => (direct.value && myLastSeq.value !== null && othersReadSeq.value >= myLastSeq.value ? myLastSeq.value : null));

/**
 * The header menu's Pinned messages list (CH6c-2). Mounted the first time it opens, then kept: before
 * that no stage asks for its pins, and kept mounted, its closing transition still runs, which is when
 * "Show" puts focus on the line (BaseModal `closed`).
 */
const pinsOpen = ref(false);
const pinsMounted = ref(false);
const openPins = () => { pinsMounted.value = true; pinsOpen.value = true; };
/** Its Files list (CH7), mounted on first open for the same reason. */
const filesOpen = ref(false);
const filesMounted = ref(false);
const openFiles = () => { filesMounted.value = true; filesOpen.value = true; };
/** "Catch me up" (CH12), offered only where the page turned it on; each opening asks once. */
const catchupOn = useChatCatchupOn();
const catchupOpen = ref(false);
const catchupMounted = ref(false);
const openCatchup = () => { catchupMounted.value = true; catchupOpen.value = true; };
</script>

<template>
  <section class="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface" :aria-label="title">
    <ChatStageHeader
      :title="title"
      :subtitle="subtitle"
      :about="about"
      :glyph="direct ? 'person' : 'group'"
      :identity="direct ? others[0]?.user_id : null"
      :people="direct ? undefined : data.members.map((m) => ({ id: m.user_id, label: m.name }))" back-label="Back to conversations" @back="$emit('back')">
      <!-- Its mute (D-CHAT23): what reaches you from it, and whether it sits in Muted. -->
      <KebabMenu trigger-label="Conversation actions" placement="bottom-end">
        <!-- CH8: search kept to this conversation, on the Search stage (`?search=&within=`). -->
        <BaseButton v-if="catchupOn" class="kebab-item" @click="openCatchup">Catch me up</BaseButton>
        <BaseButton class="kebab-item" @click="$emit('search')">Search in this conversation</BaseButton>
        <BaseButton class="kebab-item" @click="openPins">Pinned messages</BaseButton>
        <BaseButton class="kebab-item" @click="openFiles">Files</BaseButton>
        <ChatMuteItems :muted="data.conversation.muted" @set="(level: ChatMuteLevel) => $emit('mute', level)" />
      </KebabMenu>
    </ChatStageHeader>
    <ChatMessageList
      ref="log"
      :lines="lines"
      :viewer-id="viewerId"
      :viewer-name="viewerName"
      :label="title"
      :view-key="data.conversation.thread_id"
      :first-unread-seq="firstUnreadSeq ?? null"
      :before-seq="data.before_seq"
      :earlier-loading="earlierLoading ?? false"
      :earlier-failed="earlierFailed ?? false"
      noun="messages"
      empty-text="No messages yet. Say hello."
      :seen-seq="seenSeq"
      :focus-id="focusId ?? null"
      @focus-missing="walk.onMissing"
      @edit="(id: string, body: string) => $emit('edit', id, body)"
      @remove="(id: string) => $emit('remove', id)"
      @retry="(line: PendingLine) => $emit('retry', line)"
      @earlier="$emit('earlier')"
      @exit-bottom="composer?.focus()"
    />
    <p v-if="walk.lost.value" role="status" class="shrink-0 border-t border-edge-subtle px-4 py-1.5 text-center text-xs text-ink-muted">
      That message is not in this conversation any more, or it is further back than the pages loaded. Scroll up and press Show earlier to keep looking.
    </p>
    <ChatComposer ref="composer" :placeholder="`Message ${title}`" :thread-key="data.conversation.thread_id" :upload-to="data.conversation.thread_id" @send="(body: string, files: ChatFileRef[]) => $emit('send', body, files)" @up="log?.focusLast()" />
    <ChatFilesDialog v-if="filesMounted" :open="filesOpen" :thread-id="data.conversation.thread_id" :viewer-id="viewerId" @close="filesOpen = false" />
    <ChatCatchupDialog v-if="catchupMounted" :open="catchupOpen" :thread-id="data.conversation.thread_id" @close="catchupOpen = false" />
    <ChatPinnedDialog v-if="pinsMounted" :open="pinsOpen" :thread-id="data.conversation.thread_id" :viewer-id="viewerId" @close="pinsOpen = false" />
  </section>
</template>
