// Deliberately independent of migrations and the services using the store.
export type Row = Record<string, any>
export type Atom = string | number | null
export type Sql = {
  query<T extends Row = Row>(sql: string, ...params: Atom[]): T[]
  transaction<T>(f: () => T): T
}
