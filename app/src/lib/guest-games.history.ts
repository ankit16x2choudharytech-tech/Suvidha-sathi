export type MemoryGameRecord = { id: string; moves: number; score: number; completedAt: string };
export function addMemoryGameRecord(history: MemoryGameRecord[], moves: number, completedAt = new Date().toISOString()): MemoryGameRecord[] {
  const safeMoves = Math.max(1, Math.min(200, Math.floor(moves)));
  return [{ id: completedAt, moves: safeMoves, score: Math.max(0, 1000 - safeMoves * 35), completedAt }, ...history].slice(0, 20);
}
export function getMemoryGameStats(history: MemoryGameRecord[]) {
  if (!history.length) return { gamesPlayed: 0, bestMoves: null as number | null, bestScore: null as number | null, averageMoves: null as number | null };
  return {
    gamesPlayed: history.length,
    bestMoves: Math.min(...history.map(item => item.moves)),
    bestScore: Math.max(...history.map(item => item.score)),
    averageMoves: Math.round(history.reduce((sum, item) => sum + item.moves, 0) / history.length),
  };
}
