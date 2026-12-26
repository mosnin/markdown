export type GraphRecord = {
  urn: string;
  app: string;
  kind: string;
  /** The record's card: `is`, `title` and the fields its kind carries (state, due, ...). */
  card: Record<string, unknown>;
  /** When the event that last set this card happened (ISO). */
  time: string;
};

export type GraphEvent = { id: string; type: string; subject?: string | null; time: string };

export type GraphNode = {
  id: string;
  urns: string[];
  records: GraphRecord[];
  recent: GraphEvent[];
};

export type GraphAnswer =
  | { kind: "found"; node: GraphNode }
  /** The org's Graph knows nothing about this URN. */
  | { kind: "absent" }
  /** The Graph could not be asked: no bus, no org, a refusal or an outage. */
  | { kind: "unavailable"; reason: string };

export interface GraphReader {
  node(urn: string): Promise<GraphAnswer>;
  /** Bound by the server to the same organization as the graph read. */
  confirmOperate?(proof: { urn: string; state: string; event: string }): Promise<boolean>;
}
