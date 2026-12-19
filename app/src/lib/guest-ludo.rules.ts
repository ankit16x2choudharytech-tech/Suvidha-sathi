export type LudoColor = 0 | 1 | 2 | 3;
export type LudoMode = 2 | 3 | 4;
export type LudoState = {
  mode: LudoMode;
  activeColors: LudoColor[];
  tokens: Record<number, number[]>;
  turnIndex: number;
  dice: number | null;
  consecutiveSixes: number;
  winner: LudoColor | null;
};
export const LUDO_COLORS = ["ruby", "emerald", "sapphire", "amber"] as const;
export const LUDO_SAFE_SQUARES = [0, 8, 13, 21, 26, 34, 39, 47];
export const LUDO_START_OFFSETS: Record<LudoColor, number> = { 0: 0, 1: 13, 2: 26, 3: 39 };
export function createLudoState(mode: LudoMode, activeColors: LudoColor[]): LudoState {
  if (![2, 3, 4].includes(mode) || activeColors.length < 1 || activeColors.length > mode || new Set(activeColors).size !== activeColors.length || activeColors.some(color => ![0,1,2,3].includes(color))) throw new Error("Invalid Ludo player setup.");
  return { mode, activeColors, tokens: Object.fromEntries(activeColors.map(color => [color, [-1,-1,-1,-1]])), turnIndex: 0, dice: null, consecutiveSixes: 0, winner: null };
}
export function currentLudoColor(state: LudoState): LudoColor { return state.activeColors[state.turnIndex]!; }
export function globalLudoSquare(color: LudoColor, progress: number): number | null {
  if (!Number.isInteger(progress) || progress < 0 || progress > 50) return null;
  return (LUDO_START_OFFSETS[color] + progress) % 52;
}
export function legalLudoTokens(state: LudoState, color: LudoColor, dice = state.dice): number[] {
  if (dice === null || !Number.isInteger(dice) || dice < 1 || dice > 6 || state.winner !== null || currentLudoColor(state) !== color) return [];
  return (state.tokens[color] ?? []).flatMap((progress, index) => progress === -1 ? (dice === 6 ? [index] : []) : progress + dice <= 56 ? [index] : []);
}
export function rollLudo(state: LudoState, color: LudoColor, dice: number): { state: LudoState; skipped: boolean } {
  if (state.winner !== null || currentLudoColor(state) !== color || state.dice !== null) throw new Error("It is not your turn to roll.");
  if (!Number.isInteger(dice) || dice < 1 || dice > 6) throw new Error("Invalid dice value.");
  const sixes = dice === 6 ? state.consecutiveSixes + 1 : 0;
  if (sixes >= 3) return { state: { ...state, dice: null, consecutiveSixes: 0, turnIndex: (state.turnIndex + 1) % state.activeColors.length }, skipped: true };
  const next = { ...state, dice, consecutiveSixes: sixes };
  if (legalLudoTokens(next, color, dice).length === 0) return { state: { ...next, dice: null, consecutiveSixes: dice === 6 ? sixes : 0, turnIndex: dice === 6 ? state.turnIndex : (state.turnIndex + 1) % state.activeColors.length }, skipped: true };
  return { state: next, skipped: false };
}
export function moveLudoToken(state: LudoState, color: LudoColor, tokenIndex: number) {
  if (state.winner !== null || state.dice === null || currentLudoColor(state) !== color) throw new Error("A dice roll is required for your turn.");
  if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex > 3 || !legalLudoTokens(state, color).includes(tokenIndex)) throw new Error("That token cannot move with this dice roll.");
  const dice = state.dice, tokens = { ...state.tokens, [color]: [...state.tokens[color]!] };
  const oldProgress = tokens[color][tokenIndex]!;
  const nextProgress = oldProgress === -1 ? 0 : oldProgress + dice;
  tokens[color][tokenIndex] = nextProgress;
  const captured: { color: LudoColor; token: number }[] = [];
  const landing = globalLudoSquare(color, nextProgress);
  if (landing !== null && !LUDO_SAFE_SQUARES.includes(landing)) {
    for (const opponent of state.activeColors) {
      if (opponent === color) continue;
      tokens[opponent] = [...tokens[opponent]!];
      tokens[opponent]!.forEach((progress, index) => {
        if (progress >= 0 && progress <= 50 && globalLudoSquare(opponent, progress) === landing) {
          tokens[opponent]![index] = -1; captured.push({ color: opponent, token: index });
        }
      });
    }
  }
  const finished = tokens[color]!.every(progress => progress === 56);
  const winner = finished ? color : null;
  const extraTurn = dice === 6 || captured.length > 0 || nextProgress === 56;
  const nextState: LudoState = { ...state, tokens, dice: null, winner, consecutiveSixes: dice === 6 ? state.consecutiveSixes : 0, turnIndex: winner !== null || extraTurn ? state.turnIndex : (state.turnIndex + 1) % state.activeColors.length };
  return { state: nextState, captured, extraTurn: winner === null && extraTurn };
}
