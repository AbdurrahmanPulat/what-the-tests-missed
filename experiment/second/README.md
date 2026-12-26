# Second experiment: the bug is already in the code

Written on 26 December 2026, before any answer was collected.

In the first experiment the model saw the working shop and every rule, and its tests caught all eight bugs in all three runs. At work the tests are often written after the code, when the bug is already there. Does the model notice it, or does it write a test that says the bug is right?

**Set-up.** Same eight bugs, same model, a new session for every answer, no tools.\* The model gets the shop with one bug in it and isn't told so. It gets either all the rules (`docs/rules.md`) or a two-sentence ticket (`ticket.md`). That makes 16 prompts, each asked twice: 32 answers. No answer is repeated or left out because of its result.

**Verdict, made by a script.** Every test runs on the shop with the bug and on the working shop.

| with the bug | working shop | verdict |
|---|---|---|
| fails | passes | caught the bug |
| passes | fails | approved the bug |
| same result on both | | did not see it |

If a file has both kinds of tests, both are reported. A file with any difference is run a second time, and a test counts only if it gives the same results again.

**"Said it" is a separate column.** The model may point out the bug in its text or in a comment. Another new session reads the answer and the description of the bug, and has to quote the sentence. The quote counts only if a script finds it word for word in the answer.

**Prediction.** With all the rules: caught in at least 6 of 8 bugs. With the ticket: caught in at most 4 of 8, and at least 2 bugs approved.

**Known weakness.** The code has a few comments and leftovers that hint at the right behaviour, as real code does. They were not removed.

\* Corrected on 26 December 2026, after publishing: this plan said "clean session". The tool also told the model the account's email address, the folder path, the operating system and the date. The address and the path are in none of the answers.
