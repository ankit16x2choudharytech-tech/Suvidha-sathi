import { expect, test } from "bun:test";
import { winnerOf } from "../src/lib/guest-games.rules";

test("Tic-Tac-Toe recognizes all rows, columns and diagonals", () => {
  const wins = [
    ["X","X","X",null,"O",null,"O",null,null],
    [null,"O",null,"X","X","X",null,"O",null],
    [null,null,"O",null,"X",null,"X","X","X"],
    ["X",null,null,"X",null,null,"X",null,null],
    [null,"X",null,null,"X",null,null,"X",null],
    [null,null,"X",null,null,"X",null,null,"X"],
    ["X",null,null,null,"X",null,null,null,"X"],
    [null,null,"X",null,"X","O","X",null,null],
  ] as ("X" | "O" | null)[][];
  for (const board of wins) expect(winnerOf(board)).toBe("X");
});

test("Tic-Tac-Toe does not report a winner for a draw or an unfinished board", () => {
  expect(winnerOf(["X","O","X","X","O","O","O","X","X"])).toBeNull();
  expect(winnerOf(["X","O",null,null,"X",null,null,null,null])).toBeNull();
});
