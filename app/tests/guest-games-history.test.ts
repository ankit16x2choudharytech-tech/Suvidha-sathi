import { expect, test } from "bun:test";
import { addMemoryGameRecord, getMemoryGameStats } from "../src/lib/guest-games.history";

test("Memory Match records score and keeps the newest twenty games", () => {
  const first = addMemoryGameRecord([], 10, "2026-12-10T10:00:00.000Z");
  expect(first[0]).toEqual({ id: "2026-12-10T10:00:00.000Z", moves: 10, score: 650, completedAt: "2026-12-10T10:00:00.000Z" });
  let history = first;
  for (let index = 0; index < 25; index++) {
    const completedAt = new Date(Date.UTC(2026, 11, 10 + index, 10)).toISOString();
    history = addMemoryGameRecord(history, index + 1, completedAt);
  }
  expect(history).toHaveLength(20);
  expect(history[0].moves).toBe(25);
  expect(history[19].moves).toBe(6);
});

test("Memory Match statistics calculate best and average performance", () => {
  const history = [addMemoryGameRecord([], 12, "2026-12-10T10:00:00.000Z")[0], addMemoryGameRecord([], 8, "2026-12-11T10:00:00.000Z")[0], addMemoryGameRecord([], 10, "2026-12-12T10:00:00.000Z")[0]];
  expect(getMemoryGameStats(history)).toEqual({ gamesPlayed: 3, bestMoves: 8, bestScore: 720, averageMoves: 10 });
  expect(getMemoryGameStats([])).toEqual({ gamesPlayed: 0, bestMoves: null, bestScore: null, averageMoves: null });
});

test("Memory Match clamps invalid move counts to safe scoring bounds", () => {
  expect(addMemoryGameRecord([], 0, "id")[0].moves).toBe(1);
  expect(addMemoryGameRecord([], 999, "id")[0].moves).toBe(200);
});
