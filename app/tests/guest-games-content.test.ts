import { expect, test } from "bun:test";
import { normalizeWord, quizQuestions, restaurantQuestions, scrambleWord, wordChallenges } from "../src/lib/guest-games-content";

test("quiz and restaurant trivia banks contain valid multiple-choice answers",()=>{
  for(const bank of [quizQuestions,restaurantQuestions]){expect(bank).toHaveLength(5);for(const question of bank){expect(question.options).toHaveLength(4);expect(question.answer).toBeGreaterThanOrEqual(0);expect(question.answer).toBeLessThan(4);expect(question.explanation.length).toBeGreaterThan(10);}}
});

test("word challenge bank contains answerable clues and scrambling preserves every letter",()=>{
  expect(wordChallenges).toHaveLength(5);for(const challenge of wordChallenges){expect(challenge.hint.length).toBeGreaterThan(4);expect(challenge.clue.length).toBeGreaterThan(4);expect([...scrambleWord(challenge.word,()=>0.5)].sort()).toEqual([...challenge.word].sort());}
});

test("word answers are case and whitespace insensitive",()=>{
  expect(normalizeWord("  kitchen ")).toBe("KITCHEN");
  expect(normalizeWord("ice cream")).toBe("ICECREAM");
});
