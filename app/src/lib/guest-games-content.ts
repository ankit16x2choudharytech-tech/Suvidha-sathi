export type MultipleChoiceQuestion = { question: string; options: [string, string, string, string]; answer: number; explanation: string };
export type WordChallenge = { word: string; hint: string; clue: string };
export const quizQuestions: MultipleChoiceQuestion[] = [
  { question: "Which planet is known as the Red Planet?", options: ["Venus", "Mars", "Jupiter", "Mercury"], answer: 1, explanation: "Iron-rich dust gives Mars its reddish appearance." },
  { question: "How many sides does a hexagon have?", options: ["Five", "Six", "Seven", "Eight"], answer: 1, explanation: "A hexagon is a six-sided polygon." },
  { question: "Which is the largest ocean on Earth?", options: ["Atlantic", "Indian", "Arctic", "Pacific"], answer: 3, explanation: "The Pacific is the largest and deepest ocean." },
  { question: "What is the chemical symbol for gold?", options: ["Ag", "Au", "Fe", "Go"], answer: 1, explanation: "Au comes from the Latin word aurum." },
  { question: "Which instrument measures temperature?", options: ["Barometer", "Thermometer", "Compass", "Hygrometer"], answer: 1, explanation: "A thermometer measures temperature." },
];
export const restaurantQuestions: MultipleChoiceQuestion[] = [
  { question: "Which grain is traditionally used to make risotto?", options: ["Basmati", "Arborio rice", "Quinoa", "Couscous"], answer: 1, explanation: "Arborio is a short-grain rice that releases starch for a creamy risotto." },
  { question: "Hummus is traditionally made mainly from which ingredient?", options: ["Lentils", "Chickpeas", "Kidney beans", "Peas"], answer: 1, explanation: "Chickpeas are blended with tahini, lemon and other seasonings." },
  { question: "Which herb is the classic base of pesto alla Genovese?", options: ["Coriander", "Mint", "Basil", "Dill"], answer: 2, explanation: "Traditional Genovese pesto is made with fresh basil." },
  { question: "Paneer is most commonly made by curdling which ingredient?", options: ["Milk", "Rice water", "Coconut cream", "Wheat"], answer: 0, explanation: "Paneer is a fresh cheese made by curdling milk with an acid." },
  { question: "Which cooking method uses hot air circulating around food?", options: ["Poaching", "Steaming", "Baking", "Blanching"], answer: 2, explanation: "Baking cooks food using dry heat, usually in an oven." },
];
export const wordChallenges: WordChallenge[] = [
  { word: "PIZZA", hint: "A baked dish with toppings", clue: "Often sliced into triangles" },
  { word: "SPICES", hint: "They add flavour and aroma", clue: "Turmeric and cumin belong to this group" },
  { word: "WAITER", hint: "A hospitality team member", clue: "Takes orders and serves guests" },
  { word: "KITCHEN", hint: "A place where food is prepared", clue: "Chefs work here" },
  { word: "DESSERT", hint: "A sweet course", clue: "Often served after the main meal" },
];
export function scrambleWord(word: string, random: () => number = Math.random) {
  const letters = word.split("");
  for (let index = letters.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [letters[index], letters[other]] = [letters[other], letters[index]];
  }
  if (letters.join("") === word && new Set(letters).size > 1) letters.push(letters.shift()!);
  return letters.join("");
}
export function normalizeWord(value: string) { return value.trim().toUpperCase().replace(/\s+/g, ""); }
