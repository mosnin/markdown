import type { RealtimeChannel, RealtimeChannelOptions, SupabaseClient } from "@supabase/supabase-js";

/**
 * Every Supabase Realtime topic Poggle uses, in one place, and the one way to
 * open a channel on it.
 *
 * Every channel is private. Supabase Realtime authorizes a private channel by
 * running the caller's token through the RLS policies on `realtime.messages`
 * (supabase/migrations/20261208000001_private_realtime_channels.sql): a reader
 * must belong to the workspace that owns the topic's record, a writer must be
 * able to write there, and server-only topics take no writes from a browser.
 * The same policies pass a token Poggle minted for an Admetos session and a
 * Supabase Auth session token, and refuse the anon key, so RLS stays the one
 * boundary whichever sign-in is on.
 *
 * The prefixes are a wire format shared with that migration: change one and
 * change the other (src/tests/unit/realtime_topics.test.ts checks).
 */
export const REALTIME_TOPIC_KINDS = {
  /** Save and edit notices on a note (browser broadcast). */
  noteEdits: "note_edits",
  /** Who has a note open (browser presence). */
  notePresence: "note_presence",
  /** Yjs updates for a note (browser broadcast). */
  noteCrdt: "note_crdt",
  /** Yjs cursors for a note (browser presence). */
  noteCrdtAwareness: "note_crdt_awareness",
  /** Who has a branch open (browser presence). */
  branchPresence: "branch_presence",
  /** Branch presence across a workspace's branch list (browser presence). */
  branchPresenceList: "branch_presence_list",
  /** An operator run's live events (server broadcast only). */
  operatorRun: "operator_run",
  /** A project's session events (server broadcast only). */
  project: "project",
  /** A workspace's agent activity feed (server broadcast only). */
  activityFeed: "activity_feed",
} as const;

export type RealtimeTopicKind = keyof typeof REALTIME_TOPIC_KINDS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `<prefix>:<uuid>`. Anything but a UUID id is a programming error: the policies would refuse it. */
export function realtimeTopic(kind: RealtimeTopicKind, id: string): string {
  if (!UUID.test(id)) throw new Error(`Realtime topic ${kind} needs a UUID id`);
  return `${REALTIME_TOPIC_KINDS[kind]}:${id.toLowerCase()}`;
}

/** The kind and id of a topic, or null when it is not one of Poggle's. */
export function parseRealtimeTopic(topic: string): { kind: RealtimeTopicKind; id: string } | null {
  const at = topic.indexOf(":");
  if (at < 0) return null;
  const prefix = topic.slice(0, at);
  const id = topic.slice(at + 1);
  const kind = (Object.keys(REALTIME_TOPIC_KINDS) as RealtimeTopicKind[]).find((k) => REALTIME_TOPIC_KINDS[k] === prefix);
  if (!kind || !UUID.test(id)) return null;
  return { kind, id: id.toLowerCase() };
}

/**
 * Opens a private channel. The client decides who is asking: the browser's
 * client carries the signed-in person's token (`useSupabaseBrowserClient`),
 * the server's admin client the service role.
 */
export function privateChannel(
  client: SupabaseClient,
  kind: RealtimeTopicKind,
  id: string,
  config: Omit<NonNullable<RealtimeChannelOptions["config"]>, "private"> = {},
): RealtimeChannel {
  return client.channel(realtimeTopic(kind, id), { config: { ...config, private: true } });
}
