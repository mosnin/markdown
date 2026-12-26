/** Keep search ordering consistent across the native and edge engines. */
export function hybridScore(keywordScore: number, similarity: number): number {
  return keywordScore * 0.3 + similarity * 0.7;
}
