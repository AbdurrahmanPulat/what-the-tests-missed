# AI-written tests miss the rules nobody wrote down

A model wrote Playwright tests for a small shop with eight known bugs. With the rules written down it caught every one, even when the bug was already in the code. With only a short ticket its tests missed two: the cent and the date. The code alone can't tell you what is right there. The model knew that, and asked about it in the notes under the code.

<!-- table -->

| The bug | All rules, working code | All rules, bug in the code | Short ticket, bug in the code |
|---|---|---|---|
| The screen says received, the saved order says waiting | 3 of 3 | 2 of 2 | 2 of 2 |
| The discount is cut off instead of rounded, so a total can be one cent wrong | 3 of 3 | 2 of 2 | **0 of 2**, and 1 approved it |
| Two customers ordering at the same moment both get the last item | 3 of 3 | 2 of 2 | 2 of 2 |
| The order date is the day in London, so just after midnight in Istanbul it is a day behind | 3 of 3 | 2 of 2 | **0 of 2** |
| Anyone who guesses the number can open another customer’s order | 3 of 3 | 2 of 2 | 2 of 2 |
| The shop refuses the order and the page says nothing | 3 of 3 | 2 of 2 | 2 of 2 |
| A double click makes two orders | 3 of 3 | 2 of 2 | 2 of 2 |
| Cancelling does not put the items back in stock | 3 of 3 | 2 of 2 | 2 of 2 |
| **All answers** | 24 of 24 | 16 of 16 | **12 of 16**, and 1 approved it |

<!-- /table -->

Each cell says how many of the model's answers contained a test that catches the bug.

    npm ci && npx playwright install chromium && npm run show

This takes the one test that approved a bug and runs it on both shops: it passes with the bug and fails without it. After the install it took 53 seconds on a busy laptop. It needs no key and asks no model.

## What this means for writing tests with AI

Six of the bugs look wrong to anyone who reads the code: an error nobody sees, a cancelled order that keeps its stock. With the ticket and the code, the model found all six.

The other two are decisions. Is a discount of 199.9 cents 199 or 200? Is the date the customer's or the shop's? With the ticket, one answer turned the wrong rounding into a passing test. Anyone who fixes the rounding later would see that test go red.

**The question was there all along.** All four answers that missed a bug asked about it below the code block: "the discount is rounded down (1.99 on a 19.99 shade, not 2.00)", "Which time zone should the shop use?". Copy only the code into the project and the question is gone, while the test stays green. This was noticed when reading the answers afterwards. It was not one of the verdicts defined in advance.

So there is work on both sides of the prompt: write the decisions down before it, and read the notes after it.

## How it was done

| | First experiment | Second experiment |
|---|---|---|
| The model saw | all the rules, the working shop | all the rules or a two-sentence ticket, and the shop with one bug in it |
| Was it told about bugs? | It was told the tests would run against changed versions | No |
| Answers | 3 | 32: eight bugs, two briefs, two answers each |

- The bugs were chosen and committed before any test was written, and not changed afterwards.
- The definitions, the number of answers and a prediction for the second experiment were [committed before it ran](experiment/second/README.md).
- A script gives the verdict. A test catches a bug if it fails with the bug and passes without it. If it is the other way round, it approves the bug.
- The model was `claude-sonnet-5-6` on 26 December 2026, in a new session without tools for every answer. The tool used for this also told the model the account's email address, the folder path, the operating system and the date. The address and the path are in none of the answers. The prompts, the full answers and the unedited tests are in [`experiment/`](experiment) and [`tests/`](tests).

**The prediction was half wrong.** It expected the ticket to catch at most four of the eight bugs, and at least two to be approved. The ticket caught six, and one was approved.

**The model often named the bug too.** Asked to add anything the team should know, it described the bug in words in 15 of 16 answers with the rules and 12 of 16 with the ticket. A script counted a quote only if it appears word for word in the answer. Two quotes did not, and count as no.

## What the tests found in the "working" shop

Some tests failed on the shop without any bug put in. Three of them were right:

- **A slow double click makes two orders.** The button is only blocked while the first order is being placed. A second click 100 ms later gets through.
- **A quantity of 1.5 is refused without a message on the page.** The browser stops the form and shows its own hint, but the rules promise a message from the shop.
- **A malformed address stops the server.** A request for `//` crashes it.

On this branch all three are fixed. The tests are in [`tests/fixed.spec.js`](tests/fixed.spec.js), run them with `npm test`. To repeat the experiment use the `main` branch, which keeps its code unchanged.

## Check the verdicts

    npm run verify                   # all 32 answers, both shops
    npm run verify -- lost-cent      # only the answers for one bug

This runs the stored tests again and compares the verdicts with the stored ones. It takes a minute or two per answer and says which one it is on. The GitHub Actions workflow is set up to run all of them.

## What it doesn't show

One model, one small shop, two or three answers per cell. The bugs were picked in advance, and the rules name the behaviour that each bug breaks. In a real product nobody hands you that list. The shop and the scripts were built with the help of AI too.

## Try a bug yourself

    npm start                      # the working shop, http://127.0.0.1:3000
    npm run bug -- double-order    # the same shop with one bug in it

The names of the bugs are in [`bugs/index.js`](bugs/index.js), the rules in [`docs/rules.md`](docs/rules.md).
