// The browser uses the same bounded graph traversal as the Node host.
type Fields = Record<string, any>
export function walkGraph(
  client: {
    project: string
    read: (op: string, input: Fields, options?: { signal?: AbortSignal }) => Promise<Fields>
  },
  root: { kind: 'task'; id: string },
  options: {
    direction: 'upstream'
    expectedRun: string
    maxTasks: number
    maxDepth: number
    maxPages: number
  },
): Promise<Fields>
