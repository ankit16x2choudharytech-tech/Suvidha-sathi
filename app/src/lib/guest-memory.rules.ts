export type MemorySymbol = "X" | "O";
export type MemoryEventType = "flip" | "match" | "mismatch";
export type MemoryState = {
  deck: string[];
  matched: number[];
  revealed: number[];
  currentTurn: MemorySymbol;
  scoreX: number;
  scoreO: number;
  status: "playing" | "finished";
};
export function resolveMemoryFlip(state: MemoryState, cardIndex: number, now = Date.now()) {
  if (state.status !== "playing") throw new Error("This game is not accepting moves.");
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= state.deck.length) throw new Error("Invalid card.");
  if (state.deck.length !== 16 || state.deck.length % 2 !== 0) throw new Error("Invalid game deck.");
  if (state.matched.includes(cardIndex) || state.revealed.includes(cardIndex)) throw new Error("That card is already revealed.");
  const revealed = [...state.revealed, cardIndex];
  if (revealed.length === 1) return { matched: state.matched, revealed, currentTurn: state.currentTurn, scoreX: state.scoreX, scoreO: state.scoreO, status: state.status, revealUntil: null as string | null, eventType: "flip" as const, firstCardIndex: cardIndex, secondCardIndex: null as number | null };
  if (revealed.length !== 2) throw new Error("Invalid reveal state.");
  const [firstCardIndex, secondCardIndex] = revealed;
  if (state.deck[firstCardIndex] === state.deck[secondCardIndex]) {
    const matched = [...state.matched, ...revealed];
    const scoreX = state.currentTurn === "X" ? state.scoreX + 1 : state.scoreX;
    const scoreO = state.currentTurn === "O" ? state.scoreO + 1 : state.scoreO;
    return { matched, revealed: [] as number[], currentTurn: state.currentTurn, scoreX, scoreO, status: matched.length === 16 ? "finished" as const : state.status, revealUntil: null as string | null, eventType: "match" as const, firstCardIndex, secondCardIndex };
  }
  return { matched: state.matched, revealed, currentTurn: state.currentTurn, scoreX: state.scoreX, scoreO: state.scoreO, status: state.status, revealUntil: new Date(now + 1100).toISOString(), eventType: "mismatch" as const, firstCardIndex, secondCardIndex };
}
